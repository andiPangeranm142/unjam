// Daily watch core (scheduledTrigger, runs as the APP).
//
// This module is the single implementation of the watch, shared by the
// scheduled trigger (src/scheduled.js) and the admin page's "Run watch
// now" button (resolver runWatchNow). Both paths call runWatch with the
// same processRecord, so a manual run and the daily run can never drift
// apart. Storage and the Jira client are injected, so the module stays
// testable without @forge/api and never imports it.
//
// For every tracked unblock request:
//  - Ghost record (the issue key now belongs to a different issue than
//    the one the request was sent for, because a project or issue was
//    deleted and recreated) -> delete the record silently. A ghost must
//    never escalate or post a cleared comment on the new issue.
//  - Blocker Done, waiting issue Done, or the "is blocked by" link gone
//    -> post a "cleared" comment to the WAITING issue and clear tracking.
//       A failed comment still clears the record (the block is gone either
//       way); the failure is only visible in the summary error count.
//  - Still blocked, past SLA (requestedAt + slaHours), not yet escalated
//    -> post the escalation draft to the BLOCKER issue and mark escalated.
//       The record is marked escalated only AFTER the comment posts, so a
//       failed post is retried on the next run instead of being lost.
//  - Still blocked, within SLA, or already escalated -> skip (one escalation
//    per request in v1).
//
// NEVER calls Teamwork Graph here: scheduled triggers run asApp, and
// requestTeamworkGraph does not exist on asApp.
import { buildEscalationDraft } from './draft.js';
import { recordOutcome } from './outcomes.js';
import { throwIfNeedsAuth } from './consent.js';
import { DEFAULT_SETTINGS, getSettings } from './settings.js';
import { clearTracked, ghostReason, listTracked, markEscalated, stampIdentity, SLA_HOURS } from './tracking.js';

const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;

export const LAST_WATCH_RUN_KEY = 'watch:lastRun';

// Is the waiting issue still linked to this blocker via "is blocked by"?
// Normalized issueLinks (see JiraClient): a blocker link from this issue's
// point of view is { type: 'Blocks', direction: 'inward' }.
function isBlockedBy(waitingIssue, blockerKey) {
  return (waitingIssue.issueLinks ?? []).some(
    (link) =>
      link.direction === 'inward' &&
      String(link.type).toLowerCase() === 'blocks' &&
      link.linkedKey === blockerKey,
  );
}

function clearedCommentAdf(record, { blockerDone, waitingDone, blockerGone }) {
  let text;
  if (waitingDone) {
    text =
      `Unjam: ${record.issueKey} is done, so the unblock request about ` +
      `${record.blockerKey} has been closed. No further follow-up is needed.`;
  } else if (blockerDone && !blockerGone) {
    text =
      `Unjam: good news, ${record.blockerKey} is done, so this issue is no ` +
      'longer blocked. The unblock request has been closed.';
  } else {
    text =
      `Unjam: this issue is no longer blocked by ${record.blockerKey}, so the ` +
      'unblock request has been closed.';
  }
  return {
    type: 'doc',
    version: 1,
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

// Process one tracking record. Returns 'cleared' | 'escalated' | 'skipped'.
// Throws only for unexpected failures (counted by the caller); a 404 on
// either issue means the issue was deleted, which counts as cleared.
// When followUpEnabled is false, overdue records are skipped (never
// escalated) but resolved blocks are still cleared.
export async function processRecord(jira, record, now, { storage, followUpEnabled = true } = {}) {
  const { issueKey, blockerKey } = record;

  let blocker = null;
  let waiting = null;
  let blockerGone = false;
  let waitingGone = false;
  try {
    blocker = await jira.getIssue(blockerKey);
  } catch (err) {
    if (err?.status === 404) {
      blockerGone = true;
    } else {
      throw err;
    }
  }
  try {
    waiting = await jira.getIssue(issueKey);
  } catch (err) {
    if (err?.status === 404) {
      waitingGone = true;
    } else {
      throw err;
    }
  }

  // Ghost record: the key now belongs to a different issue than the one
  // the request was sent for. Delete silently; never escalate or post a
  // cleared comment on an issue the request was never about. This also
  // covers the waiting issue being gone (nothing to notify).
  if (ghostReason(record, { waiting, blocker, waitingGone, blockerGone })) {
    await clearTracked(storage, issueKey);
    return 'cleared';
  }
  // A legacy record that passed validation gets stamped with the live
  // IDs, so the next run checks identity exactly.
  await stampIdentity(storage, record, { waiting, blocker });

  const blockerDone = blockerGone || blocker?.statusCategory === 'done';
  const waitingDone = waiting.statusCategory === 'done';
  const stillBlocked = !blockerDone && isBlockedBy(waiting, blockerKey);

  if (blockerDone || waitingDone || !stillBlocked) {
    try {
      await jira.postComment(
        issueKey,
        clearedCommentAdf(record, { blockerDone, waitingDone, blockerGone }),
      );
    } catch (err) {
      // Comment failed: still clear, the block is gone either way.
      // A consent error is the exception: on a manual run it must
      // surface so the admin sees the consent prompt.
      throwIfNeedsAuth(err);
    }
    // Record the measured outcome before tracking is cleared, but
    // only for a real clear: the blocker finished, or the link was
    // removed while both issues are still open. A deleted blocker
    // and a finished waiting issue are not unblock successes.
    // Best-effort by design; recordOutcome never throws.
    if (!waitingDone && !blockerGone) {
      await recordOutcome(storage, record, {
        clearedAt: now,
        reason: blockerDone ? 'blocker-done' : 'link-removed',
      });
    }
    await clearTracked(storage, issueKey);
    return 'cleared';
  }

  const slaHours = record.slaHours ?? SLA_HOURS;
  const requestedAtMs = Date.parse(record.requestedAt);
  const deadlineMs = requestedAtMs + slaHours * MS_PER_HOUR;
  const pastSla = Number.isFinite(deadlineMs) && now.getTime() > deadlineMs;
  if (pastSla && !record.escalatedAt && followUpEnabled) {
    const daysWaiting = Math.max(
      1,
      Math.floor((now.getTime() - requestedAtMs) / MS_PER_DAY),
    );
    const draft = buildEscalationDraft({
      waitingIssue: waiting,
      blocker: blocker,
      unblocker: { accountId: record.unblockerAccountId, displayName: record.unblockerName },
      daysWaiting,
    });
    await jira.postComment(blockerKey, draft.adf);
    await markEscalated(storage, issueKey, now.toISOString());
    return 'escalated';
  }

  return 'skipped';
}

// The last completed watch run, as stored after each run (scheduled or
// manual), or null when the watch has never run on this site.
export async function getLastWatchRun(storage) {
  try {
    const stored = await storage.get(LAST_WATCH_RUN_KEY);
    return stored && typeof stored === 'object' ? stored : null;
  } catch {
    return null;
  }
}

// Run the watch over every tracked request. Returns the summary
// { checked, cleared, escalated, errors } (or { checked: 0 } when there
// is nothing tracked, matching the historical scheduled-run shape).
// Per-record errors are counted and the run continues; a failure in
// listTracked itself returns a zero-checked summary with errors: 1.
// One exception: a Forge consent error (NEEDS_AUTHENTICATION_ERR) is
// re-thrown instead of counted, so a manual run can show the consent
// prompt (the scheduled run uses asApp and cannot produce it).
// The summary is persisted as the last watch run, tagged with how it was
// triggered ('schedule' or 'manual').
export async function runWatch({ jira, storage, now = new Date(), triggeredBy = 'schedule' } = {}) {
  const summary = { checked: 0, cleared: 0, escalated: 0, errors: 0 };
  const logSummary = () => {
    console.log(
      JSON.stringify({
        event: 'unjam-daily-watch',
        ...summary,
        at: new Date().toISOString(),
      }),
    );
  };

  let records;
  try {
    records = await listTracked(storage);
  } catch {
    // Storage itself failed, so nothing could be checked.
    summary.errors += 1;
    logSummary();
    return summary;
  }

  if (!records || records.length === 0) {
    logSummary();
    try {
      await storage.set(LAST_WATCH_RUN_KEY, {
        ...summary,
        at: now.toISOString(),
        triggeredBy,
      });
    } catch {
      // The run itself succeeded; only the record of it failed.
    }
    return { checked: 0 };
  }

  // Follow-up can be disabled by the admin; a failed settings read fails
  // open (follow-up stays on) so a storage hiccup never silently stops it.
  let followUpEnabled = DEFAULT_SETTINGS.followUpEnabled;
  try {
    followUpEnabled = (await getSettings(storage)).followUpEnabled;
  } catch {
    // Keep the default.
  }
  for (const record of records) {
    summary.checked += 1;
    try {
      const outcome = await processRecord(jira, record, now, { storage, followUpEnabled });
      if (outcome === 'cleared') summary.cleared += 1;
      else if (outcome === 'escalated') summary.escalated += 1;
    } catch (err) {
      throwIfNeedsAuth(err);
      summary.errors += 1;
    }
  }

  logSummary();
  try {
    await storage.set(LAST_WATCH_RUN_KEY, {
      ...summary,
      at: now.toISOString(),
      triggeredBy,
    });
  } catch {
    // The run itself succeeded; only the record of it failed.
  }
  return summary;
}
