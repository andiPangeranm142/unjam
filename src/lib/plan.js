// Plan orchestration for Unjam (CONCEPT.md section 5.3).
// Combines the chain trace, candidate gathering, scoring and drafts into
// the two answers the surfaces need: one issue's unblock plan, and a
// project's blocked-work board. Never invents data: every unreadable source
// is recorded in `notes`, and anything that makes the answer incomplete
// is also reported structurally (`isPartial` + `partialReasons`) so no
// surface can present a partial answer as an all-clear.
//
// One primary blocker: the hero, the block cost, the draft, and the send
// all reference `primaryBlocker` (the nearest open blocker, most waiting
// first). Other open blockers stay visible in the chain, labelled as
// additional, instead of silently driving a different number.

import { blockerKeysOf, traceBlockers } from './chain.js';
import { buildCandidates } from './candidates.js';
import { throwIfNeedsAuth } from './consent.js';
import { daysBetween, scoreBlockCost, scoreUnblocker } from './scoring.js';
import { buildDraft } from './draft.js';
import { responsivenessByAccount } from './outcomes.js';

// Cap on extra getIssue calls while resolving blocker details in
// buildProjectBlocks (CONCEPT.md section 5.3).
const MAX_BLOCKER_FETCHES = 25;

// Ranked unblockers returned per plan. Applied AFTER scoring, so the
// cap keeps the strongest candidates, not the first discovered.
const MAX_UNBLOCKERS = 6;

// Project scan paging: pages of maxIssues, so the real fetch cap is
// maxIssues * PROJECT_SCAN_PAGES. The truncation note states that cap.
const PROJECT_SCAN_PAGES = 2;

// Whole days an issue has been open (0 when the creation date is unknown).
function ageOf(issue, now) {
  return issue?.created ? Math.max(0, daysBetween(issue.created, now)) : 0;
}

export function dueStatusFor(duedate, now) {
  if (!duedate) return 'none';
  const days = daysBetween(now, duedate);
  if (days < 0) return 'overdue';
  if (days <= 7) return 'dueSoon7';
  if (days <= 30) return 'dueSoon30';
  return 'none';
}

// The one blocker every surface talks about: nearest first (depth 1),
// then the one with the most issues waiting, then the oldest.
export function primaryBlockerOf(openBlockers, now = new Date()) {
  if (!openBlockers || openBlockers.length === 0) return null;
  return [...openBlockers].sort(
    (a, b) =>
      (a.depth ?? 1) - (b.depth ?? 1) ||
      (b.waitingCount ?? -1) - (a.waitingCount ?? -1) ||
      ageOf(b, now) - ageOf(a, now) ||
      String(a.key).localeCompare(String(b.key)),
  )[0];
}

// Plain-language reasons the answer may be incomplete, from the chain
// trace. Graph-signal reasons are added by buildUnblockPlan.
function chainPartialReasons(trace) {
  const reasons = [];
  if (trace.unreadable.length > 0) {
    reasons.push('A blocker could not be read, so this may be incomplete.');
  }
  if (trace.truncated) {
    reasons.push('The blocker chain was truncated, so deeper blockers may be missing.');
  }
  if (trace.cycle) {
    reasons.push('The blocker chain contains a cycle, so the full chain may not be shown.');
  }
  if (trace.depthLimited) {
    reasons.push('The blocker chain continues past the depth limit, so deeper blockers were not traced.');
  }
  return reasons;
}

export async function buildUnblockPlan(
  { jira, twg, outcomes = [] },
  issueKey,
  { cloudId = null, now = new Date(), viewerAccountId = null } = {},
) {
  const notes = [];
  const issue = await jira.getIssue(issueKey);
  const trace = await traceBlockers(jira, issueKey);
  const { chain } = trace;
  notes.push(...trace.notes);
  const partialReasons = chainPartialReasons(trace);

  const openBlockers = chain.filter((n) => n.statusCategory !== 'done');
  const generatedAt = new Date(now).toISOString();

  if (openBlockers.length === 0) {
    // An unreadable blocker means "not blocked" cannot be asserted:
    // the missing blocker might be open. Say so instead of all-clear.
    if (trace.unreadable.length > 0) {
      notes.push(
        'No open blocker could be read, but at least one blocker could not be read either, ' +
          'so this issue may still be blocked.',
      );
    } else {
      notes.push('This issue is not blocked by any open issue.');
    }
    return {
      issue,
      isBlocked: false,
      chain,
      openBlockers: [],
      primaryBlocker: null,
      otherOpenBlockerCount: 0,
      unblockers: [],
      cost: null,
      draft: null,
      tracking: null, // tracking is not read here; the resolver/action fills it in
      notes,
      isPartial: partialReasons.length > 0,
      partialReasons,
      graphPartial: false,
      generatedAt,
    };
  }

  const { candidates, notes: candidateNotes, unreadableSignals } = await buildCandidates(
    { jira, twg },
    { issue, chain, cloudId },
    { now, responsiveness: responsivenessByAccount(outcomes) },
  );
  notes.push(...candidateNotes);
  const graphPartial = (unreadableSignals ?? []).length > 0;
  if (graphPartial) {
    partialReasons.push(
      `Some people signals could not be read (${unreadableSignals.join(', ')}), ` +
        'so parts of the ranking use neutral estimates.',
    );
  }

  const scored = candidates
    .map((candidate) => ({
      ...candidate,
      ...scoreUnblocker(candidate),
      isViewer: Boolean(viewerAccountId) && candidate.accountId === viewerAccountId,
      unreadableFactors: Object.entries(candidate.signals ?? {})
        .filter(([, signal]) => signal?.unreadable)
        .map(([key]) => key),
    }))
    .sort((a, b) => b.total - a.total || a.displayName.localeCompare(b.displayName));
  const unblockers = scored.slice(0, MAX_UNBLOCKERS);
  if (scored.length > MAX_UNBLOCKERS) {
    notes.push(`Showing the top ${MAX_UNBLOCKERS} of ${scored.length} candidates by score.`);
  }

  // One primary blocker drives cost, draft, hero, and send.
  const primaryBlocker = primaryBlockerOf(openBlockers, now);
  const ageDays = ageOf(primaryBlocker, now);
  if (primaryBlocker.waitingCount === null || primaryBlocker.waitingCount === undefined) {
    notes.push(
      `Waiting count for ${primaryBlocker.key} could not be read; cost assumes 1 issue waiting.`,
    );
  }
  const cost = scoreBlockCost({
    ageDays,
    waitingCount: primaryBlocker.waitingCount ?? null,
    dueStatus: dueStatusFor(issue.duedate, now),
    priority: issue.priority,
  });

  // Draft for the top-ranked unblocker, addressed on the primary blocker.
  let draft = null;
  if (unblockers.length > 0) {
    draft = buildDraft({
      waitingIssue: issue,
      blocker: primaryBlocker,
      unblocker: unblockers[0],
      cost,
      ageDays,
      waitingCount: primaryBlocker.waitingCount ?? null,
    });
  } else {
    notes.push('No unblocker candidates could be found, so no draft was created.');
  }

  return {
    issue,
    isBlocked: true,
    chain,
    openBlockers,
    primaryBlocker,
    otherOpenBlockerCount: openBlockers.length - 1,
    unblockers,
    cost,
    draft,
    tracking: null, // tracking is not read here; the resolver/action fills it in
    notes,
    isPartial: partialReasons.length > 0,
    partialReasons,
    graphPartial,
    generatedAt,
  };
}

export async function buildProjectBlocks({ jira }, projectKey, { now = new Date(), maxIssues = 100 } = {}) {
  const notes = [];
  const partialReasons = [];
  const { issues, truncated } = await jira.searchProjectOpenIssues(projectKey, {
    maxResults: maxIssues,
    maxPages: PROJECT_SCAN_PAGES,
  });
  if (truncated) {
    notes.push(
      `Project scan truncated at ${maxIssues * PROJECT_SCAN_PAGES} open issues; ` +
        'some blocked work may be missing.',
    );
    partialReasons.push('The project scan was truncated, so some blocked work may be missing.');
  }

  const byKey = new Map(issues.map((i) => [i.key, i]));

  // Waiting counts per blocker, computed from the fetched issues (not JQL).
  const waitingCountByBlocker = new Map();
  const blockedIssues = issues.filter((i) => blockerKeysOf(i).length > 0);
  for (const issue of blockedIssues) {
    for (const blockerKey of new Set(blockerKeysOf(issue))) {
      waitingCountByBlocker.set(blockerKey, (waitingCountByBlocker.get(blockerKey) ?? 0) + 1);
    }
  }

  // Resolve blocker details: blockers inside the fetched open set are known
  // open; anything else needs a getIssue (done blockers, cross-project
  // blockers), capped at 25 fetches. Unresolvable blockers are skipped
  // rather than guessed, and counted so the board can show a partial
  // state instead of a false "No blocked work".
  const blockerCache = new Map(); // key -> Issue | null (unknown)
  let fetches = 0;
  let unreadableBlockers = 0;
  let capSkippedBlockers = 0;
  const resolveBlocker = async (key) => {
    if (byKey.has(key)) return byKey.get(key);
    if (blockerCache.has(key)) return blockerCache.get(key);
    if (fetches >= MAX_BLOCKER_FETCHES) {
      capSkippedBlockers += 1;
      blockerCache.set(key, null);
      return null;
    }
    fetches += 1;
    try {
      const blocker = await jira.getIssue(key);
      blockerCache.set(key, blocker);
      return blocker;
    } catch (err) {
      throwIfNeedsAuth(err);
      unreadableBlockers += 1;
      notes.push(`Blocker ${key} could not be read, so its row is missing from the board.`);
      blockerCache.set(key, null);
      return null;
    }
  };

  const blocks = [];
  for (const issue of blockedIssues) {
    for (const blockerKey of [...new Set(blockerKeysOf(issue))]) {
      const blocker = await resolveBlocker(blockerKey);
      if (!blocker) continue;
      if (blocker.statusCategory === 'done') continue;
      const ageDays = ageOf(blocker, now);
      const waitingCount = waitingCountByBlocker.get(blockerKey) ?? 1;
      const cost = scoreBlockCost({
        ageDays,
        waitingCount,
        dueStatus: dueStatusFor(issue.duedate, now),
        priority: issue.priority,
      });
      blocks.push({
        issue,
        blocker,
        // Person to ask first, without TWG per row (keeps the board
        // fast): the blocker's assignee first, then its reporter when
        // the blocker has no owner. The reporter is already in hand, so
        // this needs no extra lookup. topUnblockerSource tells the UI
        // which one it is, so the board can label a reporter fallback
        // instead of showing the name as if they owned the blocker.
        // This is deliberately NOT the panel's ranked recommendation:
        // a full expert ranking per row would need a chain trace plus
        // Teamwork Graph calls per row, which would break the board's
        // fast no-TWG contract. The board labels the column "Ask
        // first" and explains the difference; the panel and the Rovo
        // agent rank experts properly.
        topUnblocker: blocker.assignee ?? blocker.reporter ?? null,
        topUnblockerSource: blocker.assignee ? 'assignee' : blocker.reporter ? 'reporter' : null,
        cost,
        ageDays,
        waitingCount,
      });
    }
  }
  if (capSkippedBlockers > 0) {
    notes.push(
      `Blocker detail lookups capped at ${MAX_BLOCKER_FETCHES}; ` +
        `${capSkippedBlockers} blocker(s) were not checked.`,
    );
    partialReasons.push('Some blockers were not checked, so some blocked work may be missing.');
  }
  if (unreadableBlockers > 0) {
    partialReasons.push('A blocker could not be read, so some blocked work may be missing.');
  }

  blocks.sort((a, b) => b.cost.total - a.cost.total);

  return {
    projectKey,
    blocks,
    totalOpen: issues.length,
    // Distinct blocked issues, matching the "Blocked" label everywhere.
    // pairCount is the number of (issue, blocker) rows: an issue with
    // two open blockers is one blocked issue but two pairs.
    blockedCount: new Set(blocks.map((b) => b.issue.key)).size,
    pairCount: blocks.length,
    notes,
    isPartial: partialReasons.length > 0,
    partialReasons,
    generatedAt: new Date(now).toISOString(),
  };
}
