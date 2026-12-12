// Tracking store for sent unblock requests (CONCEPT.md section 5.3).
// Storage is injected ({ get, set, delete }, async, string keys, JSON values)
// so this module stays testable without @forge/api.
// Records live under `track:<issueKey>`; `track:index` holds the issue keys
// with an active record so the daily watch can list them all.
//
// Identity: a record also stores the numeric IDs of the waiting issue and
// the blocker issue. Issue keys are reused when a project or issue is
// deleted and recreated, so a record keyed by issue key alone can become a
// ghost that attaches to a brand-new issue with the same key. Every read
// that can see the live issues validates identity first (see
// getValidatedTracked): a ghost record is deleted and treated as no
// tracking, so it can never block a send, escalate, or post a comment.
// Records written before IDs were stored (legacy records) are checked
// honestly instead: a waiting issue created after the request was sent, or
// a blocker that no longer exists, marks the record as a ghost. A legacy
// record that passes validation is stamped with the live IDs, so later
// checks are exact.
import { throwIfNeedsAuth } from './consent.js';

export const SLA_HOURS = 48;

const INDEX_KEY = 'track:index';

function recordKey(issueKey) {
  return `track:${issueKey}`;
}

// Jira issue IDs are numeric strings; store them as strings so a numeric
// ID from one read compares equal to the string form from another.
function normalizeId(id) {
  if (id === null || id === undefined || id === '') return null;
  return String(id);
}

async function readIndex(storage) {
  const index = await storage.get(INDEX_KEY);
  return Array.isArray(index) ? index : [];
}

export async function trackRequest(
  storage,
  {
    issueKey,
    issueId = null,
    blockerKey,
    blockerId = null,
    unblockerAccountId,
    unblockerName,
    requestedAt = null,
    slaHours = SLA_HOURS,
  },
) {
  const hours = Number.isFinite(Number(slaHours)) && Number(slaHours) > 0 ? Number(slaHours) : SLA_HOURS;
  const record = {
    issueKey,
    issueId: normalizeId(issueId),
    blockerKey,
    blockerId: normalizeId(blockerId),
    unblockerAccountId,
    unblockerName,
    requestedAt: requestedAt ?? new Date().toISOString(),
    slaHours: hours,
    escalatedAt: null,
    status: 'waiting',
  };
  await storage.set(recordKey(issueKey), record);
  const index = await readIndex(storage);
  if (!index.includes(issueKey)) {
    index.push(issueKey);
    await storage.set(INDEX_KEY, index);
  }
  return record;
}

export async function getTracked(storage, issueKey) {
  const record = await storage.get(recordKey(issueKey));
  return record ?? null;
}

export async function listTracked(storage) {
  const index = await readIndex(storage);
  const records = [];
  for (const issueKey of index) {
    const record = await storage.get(recordKey(issueKey));
    if (record) records.push(record);
    // Stale index entries (record gone) are skipped, not resurrected.
  }
  return records;
}

export async function markEscalated(storage, issueKey, at = null) {
  const record = await getTracked(storage, issueKey);
  if (!record) return null;
  record.escalatedAt = at ? new Date(at).toISOString() : new Date().toISOString();
  record.status = 'escalated';
  await storage.set(recordKey(issueKey), record);
  return record;
}

export async function clearTracked(storage, issueKey) {
  const record = await storage.get(recordKey(issueKey));
  const existed = record !== null && record !== undefined;
  await storage.delete(recordKey(issueKey));
  const index = await readIndex(storage);
  const next = index.filter((key) => key !== issueKey);
  if (next.length !== index.length) {
    await storage.set(INDEX_KEY, next);
  }
  return existed;
}

// Why a record is a ghost, or null when it still belongs to the live
// issues. `waiting` and `blocker` are the live normalized issues (or null
// when not read); `waitingGone` / `blockerGone` say the read returned 404.
// A check only runs when the evidence for it was actually read, so a
// partial read never condemns a record on missing data.
export function ghostReason(record, { waiting = null, blocker = null, waitingGone = false, blockerGone = false } = {}) {
  if (!record) return null;
  if (waitingGone) return 'waiting issue no longer exists';
  const issueId = normalizeId(record.issueId);
  const blockerId = normalizeId(record.blockerId);
  if (issueId && waiting?.id && normalizeId(waiting.id) !== issueId) {
    return 'waiting issue ID does not match the tracked request';
  }
  if (blockerId && blocker?.id && normalizeId(blocker.id) !== blockerId) {
    return 'blocker issue ID does not match the tracked request';
  }
  // Legacy record checks, for records written before IDs were stored.
  if (!issueId && waiting?.created && record.requestedAt) {
    const createdMs = Date.parse(waiting.created);
    const requestedMs = Date.parse(record.requestedAt);
    if (Number.isFinite(createdMs) && Number.isFinite(requestedMs) && createdMs > requestedMs) {
      return 'waiting issue was created after the tracked request was sent';
    }
  }
  if (!blockerId && blockerGone) {
    return 'blocker issue no longer exists';
  }
  return null;
}

// Stamp a validated legacy record with the live issue IDs, so the next
// identity check is exact instead of date-based. No-op when the record
// already carries both IDs or the live IDs are unavailable.
export async function stampIdentity(storage, record, { waiting = null, blocker = null } = {}) {
  const issueId = normalizeId(record?.issueId) ?? normalizeId(waiting?.id);
  const blockerId = normalizeId(record?.blockerId) ?? normalizeId(blocker?.id);
  if (!record || (issueId === normalizeId(record.issueId) && blockerId === normalizeId(record.blockerId))) {
    return record;
  }
  const stamped = { ...record, issueId, blockerId };
  try {
    await storage.set(recordKey(record.issueKey), stamped);
  } catch {
    // Stamping is best-effort migration; a storage failure must not fail
    // the read or the watch run that validated the record.
    return record;
  }
  return stamped;
}

// Read one issue for identity validation. Returns { issue } on success,
// { gone: true } on 404, and { issue: null } when the read failed for
// another reason: identity that cannot be checked is never treated as a
// ghost, so a permission or network failure cannot delete a live record.
// Consent errors rethrow so the prompt can show.
async function readForIdentity(jira, issueKey) {
  try {
    return { issue: await jira.getIssue(issueKey), gone: false };
  } catch (err) {
    throwIfNeedsAuth(err);
    if (err?.status === 404) return { issue: null, gone: true };
    return { issue: null, gone: false };
  }
}

// Validate one already-read record against the live issues. `waiting` may
// be passed when the caller already read it (panel plan, status reads);
// the blocker is read here unless passed. A ghost record is deleted and
// null is returned; a valid record is returned, stamped with live IDs
// when it was a legacy record.
export async function validateTracked(storage, record, jira, { waiting = null, blocker = null } = {}) {
  if (!record) return null;
  let waitingGone = false;
  let blockerGone = false;
  if (!waiting) {
    const read = await readForIdentity(jira, record.issueKey);
    waiting = read.issue;
    waitingGone = read.gone;
  }
  if (!blocker && record.blockerKey) {
    const read = await readForIdentity(jira, record.blockerKey);
    blocker = read.issue;
    blockerGone = read.gone;
  }
  if (ghostReason(record, { waiting, blocker, waitingGone, blockerGone })) {
    await clearTracked(storage, record.issueKey);
    return null;
  }
  return stampIdentity(storage, record, { waiting, blocker });
}

// The tracking record for one issue, identity-validated: a ghost record
// (the key now belongs to a different issue) is deleted and reported as
// no tracking. This is the read every surface uses, so dedupe, status,
// and the panel banner can never act on a ghost.
export async function getValidatedTracked(storage, issueKey, jira, options = {}) {
  const record = await getTracked(storage, issueKey);
  if (!record) return null;
  return validateTracked(storage, record, jira, options);
}

// Every tracked record, identity-validated: ghosts are deleted and left
// out. Used by the admin tracked-request list.
export async function listValidatedTracked(storage, jira) {
  const records = await listTracked(storage);
  const valid = [];
  for (const record of records) {
    const checked = await validateTracked(storage, record, jira);
    if (checked) valid.push(checked);
  }
  return valid;
}
