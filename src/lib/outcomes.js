// Outcome ledger: the closed loop behind the action loop.
//
// When the daily watch sees a tracked request actually clear (the
// blocker is done, or the "is blocked by" link was removed while both
// issues are still open), it records one outcome here before clearing
// tracking: how long the wait lasted, whether it cleared inside the
// SLA, and whether a follow-up had to be sent first. That turns impact
// from a claim into a measurement the product itself keeps, and it
// gives the ranking a measured signal no static score can fake: who
// has actually cleared past unblock requests, and how fast.
//
// Honesty rules:
// - An outcome is recorded only for a real clear. A deleted blocker, a
//   deleted or finished waiting issue, and a ghost record are not
//   unblock successes and are never recorded (see watch.js).
// - Recording is best-effort: a storage failure must never block
//   clearing tracking or posting the cleared comment.
// - The ledger stores no display name and no message text. The
//   unblocker account ID is kept only so past clears can be matched
//   to a candidate; surfaces show aggregates and counts, never a
//   per-person league table.
// - Responsiveness is shown as a reason, not folded into the score
//   weights, so the published scoring model stays exactly as
//   documented. It appears only after two or more recorded clears,
//   so one lucky clear never reads as a track record.

export const OUTCOMES_KEY = 'outcomes:log';

// Bounded ledger: the most recent outcomes are the ones that describe
// how the team works now. Older entries fall off the end.
export const MAX_OUTCOMES = 200;

const MS_PER_HOUR = 60 * 60 * 1000;

function round1(value) {
  return Math.round(value * 10) / 10;
}

export function median(values) {
  const sorted = [...values].filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : round1((sorted[mid - 1] + sorted[mid]) / 2);
}

// Build one outcome entry from a tracking record, or null when the
// record cannot support an honest measurement (missing or unparsable
// request time). `reason` is 'blocker-done' or 'link-removed'.
export function outcomeFromRecord(record, { clearedAt = new Date(), reason } = {}) {
  const requestedMs = Date.parse(record?.requestedAt);
  const clearedMs = clearedAt instanceof Date ? clearedAt.getTime() : Date.parse(clearedAt);
  if (!Number.isFinite(requestedMs) || !Number.isFinite(clearedMs)) return null;
  const hoursToClear = round1(Math.max(0, (clearedMs - requestedMs) / MS_PER_HOUR));
  const slaHours =
    Number.isFinite(Number(record.slaHours)) && Number(record.slaHours) > 0
      ? Number(record.slaHours)
      : null;
  return {
    issueKey: record.issueKey,
    blockerKey: record.blockerKey,
    unblockerAccountId: record.unblockerAccountId ?? null,
    requestedAt: new Date(requestedMs).toISOString(),
    clearedAt: new Date(clearedMs).toISOString(),
    hoursToClear,
    slaHours,
    withinSla: slaHours === null ? null : hoursToClear <= slaHours,
    escalatedBeforeClear: Boolean(record.escalatedAt),
    reason,
  };
}

export async function listOutcomes(storage) {
  try {
    const stored = await storage.get(OUTCOMES_KEY);
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}

// Append one outcome, capped at MAX_OUTCOMES. Returns the entry, or
// null when nothing honest could be recorded. Never throws: the
// ledger must not break the watch run that clears tracking.
export async function recordOutcome(storage, record, options = {}) {
  const entry = outcomeFromRecord(record, options);
  if (!entry) return null;
  try {
    const existing = await listOutcomes(storage);
    const next = [...existing, entry].slice(-MAX_OUTCOMES);
    await storage.set(OUTCOMES_KEY, next);
    return entry;
  } catch {
    return null;
  }
}

// Aggregate proof for surfaces: how many tracked requests cleared,
// how long the typical wait lasted, and how often the SLA held.
export function summarizeOutcomes(outcomes) {
  const list = Array.isArray(outcomes) ? outcomes : [];
  const hours = list.map((o) => o?.hoursToClear).filter(Number.isFinite);
  const slaKnown = list.filter((o) => typeof o?.withinSla === 'boolean');
  const withinSlaCount = slaKnown.filter((o) => o.withinSla).length;
  return {
    clearedCount: list.length,
    medianHoursToClear: median(hours),
    withinSlaCount,
    withinSlaRate:
      slaKnown.length === 0 ? null : Math.round((withinSlaCount / slaKnown.length) * 100),
    escalatedBeforeClearCount: list.filter((o) => o?.escalatedBeforeClear).length,
  };
}

// Per-person measured responsiveness: accountId -> { clears,
// medianHours }. Callers decide the threshold for showing it; the
// ranking shows it only at two or more clears.
export function responsivenessByAccount(outcomes) {
  const byAccount = new Map();
  for (const outcome of Array.isArray(outcomes) ? outcomes : []) {
    const accountId = outcome?.unblockerAccountId;
    if (!accountId || !Number.isFinite(outcome.hoursToClear)) continue;
    if (!byAccount.has(accountId)) byAccount.set(accountId, []);
    byAccount.get(accountId).push(outcome.hoursToClear);
  }
  const result = new Map();
  for (const [accountId, hours] of byAccount) {
    result.set(accountId, { clears: hours.length, medianHours: median(hours) });
  }
  return result;
}
