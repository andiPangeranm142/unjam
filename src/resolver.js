// Backend resolver shared by the Custom UI issue panel, project page, and admin settings page.
//
// Every method returns an `{ error }` object on failure instead of throwing,
// so the frontend can render the failure as an error state with a retry.
// cloudId comes from req.context.cloudId when present (it may be absent,
// in which case TWG comment history is unavailable and the plan notes it).
//
// Authorisation: privileged methods (settings, tracked-request list
// and clearing, manual watch run, demo data) verify the invoking user
// is an admin
// server-side via the Jira permissions API (src/lib/permissions.js);
// the admin page being hidden from non-admins is not authorisation.
//
// Confirmation-before-send: getUnblockPlan and getDraft issue a
// short-lived draft token bound to the exact draft shown in the panel;
// sendRequest requires and consumes it (src/lib/draft-token.js), and
// refuses a duplicate send while a request is already tracked unless
// explicit resend intent is passed.
import ResolverModule from '@forge/resolver';
import { kvs } from '@forge/kvs';
import { throwIfNeedsAuth } from './lib/consent.js';
import { loadDemoData, DEMO_PROJECT } from './lib/demo-data.js';
import { buildDraft, withAdditionalMessage } from './lib/draft.js';
import { draftTokenError, issueDraftToken, validateDraftToken } from './lib/draft-token.js';
import { asUserJira, asUserTwg } from './lib/forge-clients.js';
import { validateIssueKey } from './lib/jira.js';
import { adminError, checkAdmin } from './lib/permissions.js';
import { buildProjectBlocks, buildUnblockPlan } from './lib/plan.js';
import { daysBetween } from './lib/scoring.js';
import { DEFAULT_SETTINGS, getSettings, saveSettings } from './lib/settings.js';
import {
  clearTracked,
  getValidatedTracked,
  listValidatedTracked,
  trackRequest,
} from './lib/tracking.js';
import { getLastWatchRun, runWatch } from './lib/watch.js';
import { listOutcomes, summarizeOutcomes } from './lib/outcomes.js';

// @forge/resolver is a CommonJS module whose class is its `default` export.
// How a default import resolves depends on the toolchain: Forge's webpack
// bundler unwraps `exports.default` for `__esModule` modules, but raw Node
// ESM and esbuild resolve it to the whole `module.exports` object instead
// ("Resolver is not a constructor" — reproduced locally, and reported by
// developers running code outside the Forge bundler). Unwrap defensively so
// this file works under every interop.
const Resolver = ResolverModule?.default ?? ResolverModule;

const resolver = new Resolver();

const MAX_MESSAGE_LENGTH = 1000;
const MAX_ACCOUNT_ID_LENGTH = 128;
const MAX_TOKEN_LENGTH = 200;

function clients() {
  return { jira: asUserJira(), twg: asUserTwg() };
}

function cloudIdOf(req) {
  return req?.context?.cloudId ?? null;
}

function viewerOf(req) {
  return req?.context?.accountId ?? null;
}

function errorText(err) {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return 'An unexpected error occurred.';
}

function personSummary(person) {
  if (!person) return null;
  return {
    accountId: person.accountId,
    displayName: person.displayName,
    ...(person.avatarUrl ? { avatarUrl: person.avatarUrl } : {}),
  };
}

// Admin settings are secondary to the plan/board data: a failed read falls
// back to defaults instead of failing the whole call.
async function readSettings() {
  try {
    return await getSettings(kvs);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

// Summarized project block for the table: only what the page renders, so a
// project with many blocked issues still returns a small response.
function summarizeProjectBlock(block) {
  return {
    issue: {
      key: block.issue.key,
      summary: block.issue.summary,
      status: block.issue.status,
      assignee: personSummary(block.issue.assignee),
    },
    blocker: {
      key: block.blocker.key,
      summary: block.blocker.summary,
      status: block.blocker.status,
      assignee: personSummary(block.blocker.assignee),
    },
    cost: block.cost
      ? { total: block.cost.total, label: block.cost.label, reasons: block.cost.reasons }
      : null,
    topUnblocker: personSummary(block.topUnblocker),
    topUnblockerSource: block.topUnblockerSource ?? null,
    ageDays: block.ageDays,
    waitingCount: block.waitingCount,
  };
}

// Context for a rebuilt draft: the blocker's age and how many issues wait on
// it. plan.draft already carries these; drafts rebuilt here (per-candidate
// draft, send path) need them computed so the posted message is just as
// informative.
function draftContextFor(blocker) {
  return {
    ageDays: blocker?.created ? Math.max(0, daysBetween(blocker.created, new Date())) : null,
    waitingCount: blocker?.waitingCount ?? null,
  };
}

// Issue a confirmation token for a draft the panel is about to show.
// A token failure must not hide the draft itself, but the send will
// refuse without one, so the failure is noted for the panel to show.
async function tokenForDraft(plan, unblocker, draft, notes) {
  try {
    return await issueDraftToken(kvs, {
      issueKey: plan.issue.key,
      blockerKey: plan.primaryBlocker.key,
      unblockerAccountId: unblocker.accountId,
      draftText: draft.text,
    });
  } catch {
    notes.push('A send confirmation could not be prepared; reload the panel before sending.');
    return null;
  }
}

// Already-sent state, shared by the draft and send paths: while a
// request is tracked for the issue, a second send is refused unless
// explicit resend intent is passed. The read is identity-validated, so
// a ghost record left by a deleted and recreated issue never blocks a
// send. The message names the existing request so the user understands
// what is already in flight.
// Identity-validated dedupe read: a storage failure reads as no existing
// request (the send paths keep their historical behaviour), but a consent
// error must surface so the prompt can show.
async function validatedExisting(jira, plan) {
  try {
    return await getValidatedTracked(kvs, plan.issue.key, jira, { waiting: plan.issue });
  } catch (err) {
    throwIfNeedsAuth(err);
    return null;
  }
}

function alreadySentError(tracking) {
  const sent = tracking.requestedAt
    ? ` on ${String(tracking.requestedAt).slice(0, 10)}`
    : '';
  return (
    `A request for ${tracking.issueKey} was already sent to ` +
    `${tracking.unblockerName ?? 'the unblocker'}${sent} and is still being tracked, ` +
    'so no second request was sent.'
  );
}

// ---------------------------------------------------------------------------
// getUnblockPlan: full plan for one issue, plus its tracking record.
// The draft ADF is stripped before returning: the panel only displays the
// draft text, and the ADF is rebuilt server-side when a request is posted.
// The shown draft carries a confirmation token the send must present.
// ---------------------------------------------------------------------------

resolver.define('getUnblockPlan', async (req) => {
  try {
    const issueKey = req?.payload?.issueKey;
    if (!issueKey || typeof issueKey !== 'string') {
      return { error: 'No issue key was provided.' };
    }
    const { jira, twg } = clients();
    const plan = await buildUnblockPlan(
      { jira, twg, outcomes: await listOutcomes(kvs) },
      issueKey,
      {
        cloudId: cloudIdOf(req),
        viewerAccountId: viewerOf(req),
      },
    );
    let tracking = null;
    try {
      tracking = await getValidatedTracked(kvs, plan.issue.key, jira, { waiting: plan.issue });
    } catch (err) {
      throwIfNeedsAuth(err);
      // Tracking is secondary: a failed read must not fail the whole plan.
      plan.notes.push('Tracking status could not be read.');
    }
    let draft = null;
    if (plan.draft && plan.unblockers.length > 0) {
      const token = await tokenForDraft(plan, plan.unblockers[0], plan.draft, plan.notes);
      draft = {
        text: plan.draft.text,
        token,
        blockerKey: plan.primaryBlocker.key,
        unblockerAccountId: plan.unblockers[0].accountId,
      };
    }
    return {
      ...plan,
      tracking,
      settings: await readSettings(),
      draft,
    };
  } catch (err) {
    throwIfNeedsAuth(err);
    return { error: `Could not load the unblock plan: ${errorText(err)}` };
  }
});

// ---------------------------------------------------------------------------
// getDraft: the exact draft for one chosen unblocker, with its
// confirmation token. The panel calls this when the user picks a
// candidate other than the top one, shows the text, and only then
// offers the send button, so every send is preceded by the shown draft.
// ---------------------------------------------------------------------------

resolver.define('getDraft', async (req) => {
  try {
    const { issueKey, unblockerAccountId, message } = req?.payload ?? {};
    if (!issueKey || typeof issueKey !== 'string' || !unblockerAccountId ||
        typeof unblockerAccountId !== 'string' ||
        unblockerAccountId.length > MAX_ACCOUNT_ID_LENGTH) {
      return { error: 'Missing issue or unblocker. Reload the panel and try again.' };
    }
    if (message !== undefined && message !== null &&
        (typeof message !== 'string' || message.length > MAX_MESSAGE_LENGTH)) {
      return { error: `The additional message must be text of at most ${MAX_MESSAGE_LENGTH} characters.` };
    }
    const { jira, twg } = clients();
    const plan = await buildUnblockPlan({ jira, twg }, issueKey, {
      cloudId: cloudIdOf(req),
      viewerAccountId: viewerOf(req),
    });
    if (!plan.isBlocked) {
      return { error: `${plan.issue.key} is no longer blocked, so there is no request to draft.` };
    }
    const existing = await validatedExisting(jira, plan);
    if (existing) {
      return { error: alreadySentError(existing), tracking: existing };
    }
    let unblocker = plan.unblockers.find((c) => c.accountId === unblockerAccountId) ?? null;
    if (!unblocker) {
      const displayName = await jira.personName(unblockerAccountId);
      unblocker = { accountId: unblockerAccountId, displayName };
    }
    const draft = withAdditionalMessage(
      buildDraft({
        waitingIssue: plan.issue,
        blocker: plan.primaryBlocker,
        unblocker,
        cost: plan.cost,
        ...draftContextFor(plan.primaryBlocker),
      }),
      message,
    );
    const notes = [];
    const token = await tokenForDraft(plan, unblocker, draft, notes);
    return {
      draftText: draft.text,
      draftToken: token,
      blockerKey: plan.primaryBlocker.key,
      unblocker: personSummary(unblocker),
      notes,
    };
  } catch (err) {
    throwIfNeedsAuth(err);
    return { error: `Could not draft the request: ${errorText(err)}` };
  }
});

// ---------------------------------------------------------------------------
// sendRequest: post the unblock request comment to the primary blocker
// issue (as the user) and start SLA tracking. Requires the confirmation
// token issued for the shown draft, and refuses duplicates while a
// request is already tracked unless resend intent is explicit.
// ---------------------------------------------------------------------------

resolver.define('sendRequest', async (req) => {
  try {
    const { issueKey, blockerKey, unblockerAccountId, message, draftToken, resend } =
      req?.payload ?? {};
    if (!issueKey || typeof issueKey !== 'string' || !blockerKey ||
        typeof blockerKey !== 'string' || !unblockerAccountId ||
        typeof unblockerAccountId !== 'string' ||
        unblockerAccountId.length > MAX_ACCOUNT_ID_LENGTH) {
      return {
        error: 'Missing issue, blocker, or unblocker. Reload the panel and try again.',
      };
    }
    if (message !== undefined && message !== null &&
        (typeof message !== 'string' || message.length > MAX_MESSAGE_LENGTH)) {
      return { error: `The additional message must be text of at most ${MAX_MESSAGE_LENGTH} characters.` };
    }
    if (draftToken !== undefined && draftToken !== null &&
        (typeof draftToken !== 'string' || draftToken.length > MAX_TOKEN_LENGTH)) {
      return { error: draftTokenError('missing') };
    }
    const { jira, twg } = clients();
    const plan = await buildUnblockPlan({ jira, twg }, issueKey, {
      cloudId: cloudIdOf(req),
      viewerAccountId: viewerOf(req),
    });
    if (!plan.isBlocked) {
      return { error: `${plan.issue.key} is no longer blocked, so there is no request to send.` };
    }
    if (blockerKey !== plan.primaryBlocker.key) {
      return {
        error:
          `The primary blocker of ${plan.issue.key} is now ${plan.primaryBlocker.key}, ` +
          'so the shown draft no longer applies. Reload the panel and confirm the new draft.',
      };
    }
    const blocker = plan.primaryBlocker;
    let unblocker = plan.unblockers.find((c) => c.accountId === unblockerAccountId) ?? null;
    let unblockerName = unblocker?.displayName;
    if (!unblocker) {
      unblockerName = await jira.personName(unblockerAccountId);
      unblocker = { accountId: unblockerAccountId, displayName: unblockerName };
    }

    // Dedupe before consuming the token: a refused duplicate must not
    // burn the confirmation, and must never reset the SLA clock.
    const existing = await validatedExisting(jira, plan);
    if (existing && resend !== true) {
      return { error: alreadySentError(existing), tracking: existing };
    }

    const draft = withAdditionalMessage(
      buildDraft({
        waitingIssue: plan.issue,
        blocker,
        unblocker,
        cost: plan.cost,
        ...draftContextFor(blocker),
      }),
      message,
    );

    const validation = await validateDraftToken(kvs, draftToken, {
      issueKey: plan.issue.key,
      blockerKey: blocker.key,
      unblockerAccountId,
      draftText: draft.text,
    });
    if (!validation.ok) {
      return { error: draftTokenError(validation.reason) };
    }

    const { id: commentId } = await jira.postComment(blocker.key, draft.adf);

    // Tracking failure must not fail the call: the comment is already live.
    // The SLA comes from the admin settings (48h default).
    let tracking = null;
    const notes = [];
    try {
      const settings = await readSettings();
      tracking = await trackRequest(kvs, {
        issueKey: plan.issue.key,
        issueId: plan.issue.id,
        blockerKey: blocker.key,
        blockerId: blocker.id,
        unblockerAccountId,
        unblockerName,
        slaHours: settings.slaHours,
      });
    } catch {
      notes.push(
        'The request was posted, but tracking could not be saved, so automatic ' +
          'follow-up is not active for this request.',
      );
    }
    return {
      posted: { commentId, issueKey: blocker.key, waitingIssueKey: plan.issue.key },
      tracking,
      notes,
    };
  } catch (err) {
    throwIfNeedsAuth(err);
    return { error: `Could not send the request: ${errorText(err)}` };
  }
});

// ---------------------------------------------------------------------------
// getProjectBlocks: blocked work in a project, costliest first.
// ---------------------------------------------------------------------------

resolver.define('getProjectBlocks', async (req) => {
  try {
    const projectKey = req?.payload?.projectKey;
    if (!projectKey || typeof projectKey !== 'string') {
      return { error: 'No project key was provided.' };
    }
    const result = await buildProjectBlocks(clients(), projectKey);
    return {
      projectKey: result.projectKey,
      totalOpen: result.totalOpen,
      blockedCount: result.blockedCount,
      pairCount: result.pairCount,
      isPartial: result.isPartial,
      partialReasons: result.partialReasons,
      notes: result.notes,
      generatedAt: result.generatedAt,
      outcomes: summarizeOutcomes(await listOutcomes(kvs)),
      settings: await readSettings(),
      blocks: result.blocks.map(summarizeProjectBlock),
    };
  } catch (err) {
    throwIfNeedsAuth(err);
    return { error: `Could not load blocked work: ${errorText(err)}` };
  }
});

// ---------------------------------------------------------------------------
// getTracking: the active tracking record for one issue, if any.
// The invoking user must be able to see the issue (checked asUser)
// before any tracking data is returned; the key is normalised first,
// so a lowercase key finds the same record the send stored.
// ---------------------------------------------------------------------------

resolver.define('getTracking', async (req) => {
  try {
    const rawKey = req?.payload?.issueKey;
    if (!rawKey || typeof rawKey !== 'string') {
      return { error: 'No issue key was provided.' };
    }
    let issueKey;
    try {
      issueKey = validateIssueKey(rawKey);
    } catch {
      return { error: `"${rawKey}" is not a valid issue key.` };
    }
    const jira = asUserJira();
    let waiting;
    try {
      waiting = await jira.getIssue(issueKey);
    } catch (err) {
      throwIfNeedsAuth(err);
      return {
        error:
          `Could not check the request status for ${issueKey}. ` +
          'The issue may not exist, or you may not have permission to see it.',
      };
    }
    const tracking = await getValidatedTracked(kvs, issueKey, jira, { waiting });
    return { tracking };
  } catch (err) {
    throwIfNeedsAuth(err);
    return { error: `Could not load tracking status: ${errorText(err)}` };
  }
});

// ---------------------------------------------------------------------------
// getSettings / saveSettings: admin settings for the Configure page
// (jira:adminPage, useAsConfig). Both verify site-admin server-side;
// values are normalized server-side, so the page can never persist an
// invalid SLA or threshold.
// ---------------------------------------------------------------------------

resolver.define('getSettings', async () => {
  try {
    const check = await checkAdmin(asUserJira());
    if (!check.isAdmin) {
      return { error: adminError('view Unjam settings', check) };
    }
    return { settings: await getSettings(kvs) };
  } catch (err) {
    throwIfNeedsAuth(err);
    return { error: `Could not load settings: ${errorText(err)}` };
  }
});

resolver.define('saveSettings', async (req) => {
  try {
    const check = await checkAdmin(asUserJira());
    if (!check.isAdmin) {
      return { error: adminError('change Unjam settings', check) };
    }
    const settings = await saveSettings(kvs, req?.payload?.settings ?? {});
    return { settings };
  } catch (err) {
    throwIfNeedsAuth(err);
    return { error: `Could not save settings: ${errorText(err)}` };
  }
});

// ---------------------------------------------------------------------------
// loadDemoData: create the ORB demo scenario (docs/DEMO_DATA.md) as the
// clicking user. Site admin or ORB project admin only, verified
// server-side. Opt-in only: the project page offers the button solely
// on an empty board, and the loader itself refuses to seed into a
// project that already has open issues, so existing data is never
// overwritten. A partial failure reports the issues already created.
// ---------------------------------------------------------------------------

resolver.define('loadDemoData', async (req) => {
  try {
    const jira = asUserJira();
    const check = await checkAdmin(jira, { projectKey: DEMO_PROJECT.key });
    if (!check.isAdmin) {
      return {
        error: adminError(
          'load the demo data',
          check,
          `a Jira site admin or a project admin of ${DEMO_PROJECT.key}`,
        ),
      };
    }
    const result = await loadDemoData(jira, {
      now: new Date(),
      fallbackAccountId: req?.context?.accountId ?? null,
    });
    return result;
  } catch (err) {
    throwIfNeedsAuth(err);
    return {
      error: `Could not load the demo data: ${errorText(err)}`,
      ...(Array.isArray(err?.createdIssues)
        ? { createdIssues: err.createdIssues, partialFailure: true }
        : {}),
    };
  }
});

// ---------------------------------------------------------------------------
// getTrackedRequests: every request the daily watch is following, plus
// the last watch run (scheduled or manual). The admin page renders this
// as its "Tracked requests" section. Records are identity-validated, so
// ghosts left by deleted and recreated issues are removed, not listed.
// Site admin only: the list spans the whole site, including issues the
// caller may not see.
// ---------------------------------------------------------------------------

resolver.define('getTrackedRequests', async () => {
  try {
    const check = await checkAdmin(asUserJira());
    if (!check.isAdmin) {
      return { error: adminError('view tracked requests', check) };
    }
    const records = await listValidatedTracked(kvs, asUserJira());
    const nowMs = Date.now();
    const requests = records.map((record) => {
      const requestedAtMs = Date.parse(record.requestedAt);
      const slaHours = record.slaHours ?? 48;
      const deadlineMs = requestedAtMs + slaHours * 60 * 60 * 1000;
      const overdue = Number.isFinite(deadlineMs) && nowMs > deadlineMs;
      return {
        issueKey: record.issueKey,
        blockerKey: record.blockerKey,
        unblockerName: record.unblockerName ?? null,
        requestedAt: record.requestedAt,
        slaHours,
        slaDeadline: Number.isFinite(deadlineMs) ? new Date(deadlineMs).toISOString() : null,
        escalatedAt: record.escalatedAt ?? null,
        status: record.escalatedAt ? 'escalated' : overdue ? 'overdue' : 'waiting',
      };
    });
    const lastRun = await getLastWatchRun(kvs);
    return { requests, lastRun };
  } catch (err) {
    throwIfNeedsAuth(err);
    return { error: `Could not load tracked requests: ${errorText(err)}` };
  }
});

// ---------------------------------------------------------------------------
// clearTrackedRequest: admin escape hatch. Remove one tracked request
// without touching any issue, for a stale record an admin wants gone
// (for example one left behind by a deleted project). Site admin only,
// verified server-side like the other privileged methods. Clearing a
// record that does not exist is a normal answer, not an error.
// ---------------------------------------------------------------------------

resolver.define('clearTrackedRequest', async (req) => {
  try {
    const check = await checkAdmin(asUserJira());
    if (!check.isAdmin) {
      return { error: adminError('clear tracked requests', check) };
    }
    const rawKey = req?.payload?.issueKey;
    if (!rawKey || typeof rawKey !== 'string') {
      return { error: 'No issue key was provided.' };
    }
    let issueKey;
    try {
      issueKey = validateIssueKey(rawKey);
    } catch {
      return { error: `"${rawKey}" is not a valid issue key.` };
    }
    const cleared = await clearTracked(kvs, issueKey);
    return { cleared, issueKey };
  } catch (err) {
    throwIfNeedsAuth(err);
    return { error: `Could not clear the tracked request: ${errorText(err)}` };
  }
});

// ---------------------------------------------------------------------------
// runWatchNow: run the daily watch on demand, as the invoking admin.
// Site admin only, verified server-side. Calls the SAME runWatch code
// as the scheduled trigger (src/lib/watch.js): no duplicated logic, and
// the same anti-double-escalation guard applies. Follow-up comments
// post as the admin who clicked the button, not as the app; the
// scheduled run still posts as the app.
// ---------------------------------------------------------------------------

resolver.define('runWatchNow', async () => {
  try {
    const jira = asUserJira();
    const check = await checkAdmin(jira);
    if (!check.isAdmin) {
      return { error: adminError('run the daily watch', check) };
    }
    const summary = await runWatch({
      jira,
      storage: kvs,
      now: new Date(),
      triggeredBy: 'manual',
    });
    return {
      summary: {
        checked: summary.checked ?? 0,
        cleared: summary.cleared ?? 0,
        escalated: summary.escalated ?? 0,
        errors: summary.errors ?? 0,
      },
    };
  } catch (err) {
    throwIfNeedsAuth(err);
    return { error: `Could not run the watch: ${errorText(err)}` };
  }
});


export const handler = resolver.getDefinitions();
