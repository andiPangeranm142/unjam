// Rovo action handlers (thin: one shared plan engine, small projections).
//
// Every handler follows the same contract (CONCEPT.md section 5.4):
//  - issueKey defaults to payload.context.jira.issueKey; cloudId comes from
//    payload.context.cloudId and may be null (TWG comment history is then
//    unavailable and the plan says so in `notes`).
//  - Total failure returns { error: '<clear message>' } — handlers never throw.
//  - Valid domain states are NOT errors: a non-blocked issue returns its
//    normal shape with empty lists / null cost plus explanatory notes. Only
//    sendUnblockRequest (a write that cannot be performed) returns { error }
//    for "not blocked" / "no unblocker", because there is nothing to send.
//  - Partial answers are labelled: `isPartial` + `partialReasons` ride
//    along with `notes`, so the agent never presents incomplete data
//    (an unreadable blocker, unreadable people signals) as an all-clear.
//  - Tracking reads are identity-validated: a ghost record left by a
//    deleted and recreated issue is removed and never blocks a send or
//    reports a status for the new issue.
//  - Confirmation-before-send is enforced server-side: draft-unblock-
//    request issues a short-lived draft token bound to the exact draft,
//    and send-unblock-request requires and consumes it. A send without
//    a shown, confirmed draft is refused, whoever calls it (agent, MCP
//    client, or anything else). Duplicate sends are refused while a
//    request is tracked, unless explicit resend intent is passed.
//  - Responses stay small (<100 KB): chain nodes and candidates are
//    summarized, unblockers are capped at 6, project blocks at 10.
import { kvs } from '@forge/kvs';
import { NEEDS_AUTHENTICATION_ERR, throwIfNeedsAuth } from './lib/consent.js';
import { buildDraft } from './lib/draft.js';
import { draftTokenError, issueDraftToken, validateDraftToken } from './lib/draft-token.js';
import { asUserJira, asUserTwg } from './lib/forge-clients.js';
import { validateIssueKey } from './lib/jira.js';
import { buildProjectBlocks, buildUnblockPlan } from './lib/plan.js';
import { daysBetween } from './lib/scoring.js';
import { DEFAULT_SETTINGS, getSettings } from './lib/settings.js';
import { getValidatedTracked, trackRequest } from './lib/tracking.js';

const MAX_UNBLOCKERS = 6;
const MAX_PROJECT_BLOCKS = 10;
const MAX_MESSAGE_LENGTH = 1000;
const MAX_UNBLOCKER_LENGTH = 100;
const MAX_TOKEN_LENGTH = 200;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function clients() {
  return { jira: asUserJira(), twg: asUserTwg() };
}

function inputOf(payload, name) {
  // Action inputs arrive as top-level payload keys; fall back to a nested
  // `input` object defensively in case the runtime wraps them.
  const value = payload?.[name] ?? payload?.input?.[name];
  return typeof value === 'string' ? value.trim() : value;
}

function resolveIssueKey(payload) {
  return inputOf(payload, 'issueKey') || payload?.context?.jira?.issueKey || null;
}

function cloudIdOf(payload) {
  return payload?.context?.cloudId ?? null;
}

function viewerOf(payload) {
  return payload?.context?.accountId ?? payload?.context?.user?.accountId ?? null;
}

function errorText(err) {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return 'An unexpected error occurred.';
}

// Action surfaces (Rovo chat, MCP clients) cannot show the Forge
// consent prompt the way Custom UI can, so a consent failure becomes a
// plain instruction instead of an opaque authentication error.
function handlerError(prefix, err) {
  if (err?.name === NEEDS_AUTHENTICATION_ERR) {
    return {
      error:
        'Unjam needs your permission to act in Jira. Open the Unjam panel ' +
        'on an issue, approve access, then try again.',
    };
  }
  return { error: `${prefix}: ${errorText(err)}` };
}

function personSummary(person) {
  if (!person) return null;
  return { accountId: person.accountId, displayName: person.displayName };
}

function summarizeChainNode(node) {
  return {
    key: node.key,
    summary: node.summary,
    status: node.status,
    statusCategory: node.statusCategory,
    assignee: personSummary(node.assignee),
    depth: node.depth,
    waitingCount: node.waitingCount,
  };
}

function summarizeUnblocker(candidate) {
  return {
    name: candidate.displayName,
    accountId: candidate.accountId,
    total: candidate.total,
    breakdown: candidate.breakdown,
    reasons: candidate.reasons,
    ...(candidate.isViewer ? { isViewer: true } : {}),
    ...(candidate.unreadableFactors?.length
      ? { unreadableFactors: candidate.unreadableFactors }
      : {}),
  };
}

function summarizeProjectBlock(block) {
  return {
    issueKey: block.issue.key,
    summary: block.issue.summary,
    blockerKey: block.blocker.key,
    blockerSummary: block.blocker.summary,
    ageDays: block.ageDays,
    waitingCount: block.waitingCount,
    cost: block.cost
      ? { total: block.cost.total, label: block.cost.label, reasons: block.cost.reasons }
      : null,
    // The board's "ask first" person (blocker assignee, or reporter
    // fallback), not a ranked recommendation. Named askFirst so the
    // agent cannot present it as the panel's top-ranked unblocker.
    askFirst: block.topUnblocker
      ? {
          name: block.topUnblocker.displayName,
          accountId: block.topUnblocker.accountId,
          source: block.topUnblockerSource ?? null,
        }
      : null,
  };
}

// Resolve the requested unblocker: an accountId or display name that matches
// a ranked candidate wins; otherwise fall back to Jira user search.
// Returns { person } | { ambiguous: [names] } | null. An ambiguous name
// never resolves silently to a possibly wrong person.
async function resolveUnblocker(jira, plan, input) {
  const needle = String(input).trim();
  if (!needle) {
    const top = plan.unblockers[0] ?? null;
    return top ? { person: top } : null;
  }
  const byId = plan.unblockers.find((c) => c.accountId === needle);
  if (byId) return { person: byId };
  const byName = plan.unblockers.filter(
    (c) => c.displayName && c.displayName.toLowerCase() === needle.toLowerCase(),
  );
  if (byName.length === 1) return { person: byName[0] };
  if (byName.length > 1) {
    return { ambiguous: byName.map((c) => c.displayName) };
  }
  const matches = await jira.searchPeople(needle);
  if (matches.length === 0) return null;
  const exact = matches.filter(
    (u) => String(u.displayName ?? '').trim().toLowerCase() === needle.toLowerCase(),
  );
  if (exact.length === 1) return { person: exact[0] };
  if (exact.length > 1) return { ambiguous: exact.map((u) => u.displayName) };
  if (matches.length === 1) return { person: matches[0] };
  return { ambiguous: matches.slice(0, 5).map((u) => u.displayName) };
}

function ambiguousError(requested, names) {
  return {
    error:
      `More than one Jira user matches "${requested}": ${names.join(', ')}. ` +
      'Ask the user which person they mean, using the full name, before drafting or sending.',
  };
}

function notFoundError(requested) {
  return {
    error:
      `Could not find a Jira user matching "${requested}". ` +
      'Try a full name, or leave the unblocker blank to use the top-ranked candidate.',
  };
}

// Context for a rebuilt draft: the blocker's age and how many issues wait on
// it. plan.draft already carries these; drafts rebuilt here (named unblocker
// / send path) need them computed so the message is just as informative.
function draftContextFor(blocker) {
  return {
    ageDays: blocker?.created ? Math.max(0, daysBetween(blocker.created, new Date())) : null,
    waitingCount: blocker?.waitingCount ?? null,
  };
}

// Append a custom message as an extra paragraph to a draft's ADF body.
// Defensive: if the ADF is malformed, return it unchanged rather than failing.
function appendParagraph(adf, text) {
  if (!adf || !Array.isArray(adf.content)) return adf;
  return {
    ...adf,
    content: [
      ...adf.content,
      { type: 'paragraph', content: [{ type: 'text', text }] },
    ],
  };
}

// Validate the optional unblocker/message/token inputs shared by the
// draft and send actions. Returns an { error } object or null.
function validateTextInputs(payload) {
  const unblocker = inputOf(payload, 'unblocker');
  if (unblocker !== undefined && unblocker !== null &&
      (typeof unblocker !== 'string' || unblocker.length > MAX_UNBLOCKER_LENGTH)) {
    return { error: `The unblocker must be a name of at most ${MAX_UNBLOCKER_LENGTH} characters.` };
  }
  const message = inputOf(payload, 'message');
  if (message !== undefined && message !== null &&
      (typeof message !== 'string' || message.length > MAX_MESSAGE_LENGTH)) {
    return { error: `The additional message must be text of at most ${MAX_MESSAGE_LENGTH} characters.` };
  }
  const draftToken = inputOf(payload, 'draftToken');
  if (draftToken !== undefined && draftToken !== null &&
      (typeof draftToken !== 'string' || draftToken.length > MAX_TOKEN_LENGTH)) {
    return { error: draftTokenError('missing') };
  }
  return null;
}

// ---------------------------------------------------------------------------
// getBlockers: "What is blocking this issue?"
// ---------------------------------------------------------------------------

export async function getBlockers(payload) {
  try {
    const issueKey = resolveIssueKey(payload);
    if (!issueKey) {
      return { error: 'No issue specified. Open an issue in Jira or provide an issueKey.' };
    }
    const plan = await buildUnblockPlan(clients(), issueKey, {
      cloudId: cloudIdOf(payload),
      viewerAccountId: viewerOf(payload),
    });
    return {
      issueKey: plan.issue.key,
      summary: plan.issue.summary,
      isBlocked: plan.isBlocked,
      primaryBlockerKey: plan.primaryBlocker?.key ?? null,
      chain: plan.chain.map(summarizeChainNode),
      isPartial: plan.isPartial,
      partialReasons: plan.partialReasons,
      notes: plan.notes,
    };
  } catch (err) {
    return handlerError('Could not load blockers', err);
  }
}

// ---------------------------------------------------------------------------
// findUnblockers: "Who can unblock this issue?"
// ---------------------------------------------------------------------------

export async function findUnblockers(payload) {
  try {
    const issueKey = resolveIssueKey(payload);
    if (!issueKey) {
      return { error: 'No issue specified. Open an issue in Jira or provide an issueKey.' };
    }
    const plan = await buildUnblockPlan(clients(), issueKey, {
      cloudId: cloudIdOf(payload),
      viewerAccountId: viewerOf(payload),
    });
    return {
      issueKey: plan.issue.key,
      summary: plan.issue.summary,
      isBlocked: plan.isBlocked,
      primaryBlockerKey: plan.primaryBlocker?.key ?? null,
      unblockers: plan.unblockers.slice(0, MAX_UNBLOCKERS).map(summarizeUnblocker),
      isPartial: plan.isPartial,
      partialReasons: plan.partialReasons,
      notes: plan.notes,
    };
  } catch (err) {
    return handlerError('Could not find unblockers', err);
  }
}

// ---------------------------------------------------------------------------
// getBlockCost: "How expensive is this blocker?" (issue or project)
// ---------------------------------------------------------------------------

export async function getBlockCost(payload) {
  try {
    const projectKey = inputOf(payload, 'projectKey');
    if (projectKey) {
      const result = await buildProjectBlocks(clients(), projectKey);
      return {
        projectKey: result.projectKey,
        totalOpen: result.totalOpen,
        blockedCount: result.blockedCount,
        pairCount: result.pairCount,
        blocks: result.blocks.slice(0, MAX_PROJECT_BLOCKS).map(summarizeProjectBlock),
        isPartial: result.isPartial,
        partialReasons: result.partialReasons,
        notes: result.notes,
      };
    }
    const issueKey = resolveIssueKey(payload);
    if (!issueKey) {
      return {
        error: 'No issue or project specified. Provide an issueKey or a projectKey.',
      };
    }
    const plan = await buildUnblockPlan(clients(), issueKey, {
      cloudId: cloudIdOf(payload),
      viewerAccountId: viewerOf(payload),
    });
    return {
      issueKey: plan.issue.key,
      summary: plan.issue.summary,
      isBlocked: plan.isBlocked,
      primaryBlockerKey: plan.primaryBlocker?.key ?? null,
      cost: plan.cost,
      isPartial: plan.isPartial,
      partialReasons: plan.partialReasons,
      notes: plan.notes,
    };
  } catch (err) {
    return handlerError('Could not calculate block cost', err);
  }
}

// ---------------------------------------------------------------------------
// draftUnblockRequest: "Draft an unblock request for me."
// Issues the confirmation token the send step will require.
// ---------------------------------------------------------------------------

export async function draftUnblockRequest(payload) {
  try {
    const issueKey = resolveIssueKey(payload);
    if (!issueKey) {
      return { error: 'No issue specified. Open an issue in Jira or provide an issueKey.' };
    }
    const invalid = validateTextInputs(payload);
    if (invalid) return invalid;
    const { jira, twg } = clients();
    const plan = await buildUnblockPlan({ jira, twg }, issueKey, {
      cloudId: cloudIdOf(payload),
      viewerAccountId: viewerOf(payload),
    });
    if (!plan.isBlocked) {
      return {
        issueKey: plan.issue.key,
        blockerKey: null,
        unblocker: null,
        draftText: null,
        draftToken: null,
        isPartial: plan.isPartial,
        partialReasons: plan.partialReasons,
        notes: plan.notes,
      };
    }
    const blocker = plan.primaryBlocker;
    const requested = inputOf(payload, 'unblocker');
    let unblocker;
    let draft = plan.draft;
    if (requested) {
      const resolved = await resolveUnblocker(jira, plan, requested);
      if (resolved?.ambiguous) return ambiguousError(requested, resolved.ambiguous);
      if (!resolved?.person) return notFoundError(requested);
      unblocker = resolved.person;
      draft = buildDraft({
        waitingIssue: plan.issue,
        blocker,
        unblocker,
        cost: plan.cost,
        ...draftContextFor(blocker),
      });
    } else {
      unblocker = plan.unblockers[0] ?? null;
      if (!unblocker || !draft) {
        return {
          issueKey: plan.issue.key,
          blockerKey: blocker.key,
          unblocker: null,
          draftText: null,
          draftToken: null,
          isPartial: plan.isPartial,
          partialReasons: plan.partialReasons,
          notes: [
            ...plan.notes,
            'No unblocker candidate was found for this blocker. It may be ' +
              'unassigned with no recent contributors or similar resolved work.',
          ],
        };
      }
    }
    const notes = [...plan.notes];
    let draftToken = null;
    try {
      draftToken = await issueDraftToken(kvs, {
        issueKey: plan.issue.key,
        blockerKey: blocker.key,
        unblockerAccountId: unblocker.accountId,
        draftText: draft.text,
      });
    } catch {
      notes.push(
        'A send confirmation could not be prepared, so this draft cannot be sent yet. ' +
          'Draft again in a minute.',
      );
    }
    return {
      issueKey: plan.issue.key,
      blockerKey: blocker.key,
      unblocker: personSummary(unblocker),
      draftText: draft.text,
      draftToken,
      isPartial: plan.isPartial,
      partialReasons: plan.partialReasons,
      notes,
    };
  } catch (err) {
    return handlerError('Could not draft the unblock request', err);
  }
}

// ---------------------------------------------------------------------------
// sendUnblockRequest: post the request comment to the PRIMARY BLOCKER
// issue (as the user) and start SLA tracking. This is the only CREATE
// action. Requires the draft token from draft-unblock-request (proof
// the draft was shown and confirmed) and refuses duplicates while a
// request is tracked, unless resend intent is explicit.
// ---------------------------------------------------------------------------

export async function sendUnblockRequest(payload) {
  try {
    const issueKey = resolveIssueKey(payload);
    if (!issueKey) {
      return { error: 'No issue specified. Open an issue in Jira or provide an issueKey.' };
    }
    const invalid = validateTextInputs(payload);
    if (invalid) return invalid;
    const { jira, twg } = clients();
    const plan = await buildUnblockPlan({ jira, twg }, issueKey, {
      cloudId: cloudIdOf(payload),
      viewerAccountId: viewerOf(payload),
    });
    if (!plan.isBlocked) {
      return {
        error: `${plan.issue.key} is not blocked by any open issue, so there is no unblock request to send.`,
      };
    }
    const blocker = plan.primaryBlocker;
    const requested = inputOf(payload, 'unblocker');
    let unblocker;
    if (requested) {
      const resolved = await resolveUnblocker(jira, plan, requested);
      if (resolved?.ambiguous) return ambiguousError(requested, resolved.ambiguous);
      if (!resolved?.person) return notFoundError(requested);
      unblocker = resolved.person;
    } else {
      unblocker = plan.unblockers[0] ?? null;
      if (!unblocker) {
        return {
          error:
            `No one was found who can unblock ${plan.issue.key}. The blocker ` +
            `${blocker.key} may be unassigned with no recent contributors. ` +
            'Ask the blocker’s team directly, or assign the blocker first.',
        };
      }
    }

    // Dedupe before consuming the token: a refused duplicate must not
    // burn the confirmation, and must never reset the SLA clock.
    let existing = null;
    try {
      existing = await getValidatedTracked(kvs, plan.issue.key, jira, {
        waiting: plan.issue,
      });
    } catch (err) {
      throwIfNeedsAuth(err);
      existing = null;
    }
    if (existing && inputOf(payload, 'resend') !== true) {
      const sent = existing.requestedAt
        ? ` on ${String(existing.requestedAt).slice(0, 10)}`
        : '';
      return {
        error:
          `A request for ${plan.issue.key} was already sent to ` +
          `${existing.unblockerName ?? 'the unblocker'}${sent} and is still being tracked, ` +
          'so no second request was sent. Only send again if the user explicitly ' +
          'asks to resend, with resend set to true and a fresh confirmed draft.',
        tracking: existing,
      };
    }

    let draft = buildDraft({
      waitingIssue: plan.issue,
      blocker,
      unblocker,
      cost: plan.cost,
      ...draftContextFor(blocker),
    });
    let draftText = draft.text;

    const validation = await validateDraftToken(kvs, inputOf(payload, 'draftToken'), {
      issueKey: plan.issue.key,
      blockerKey: blocker.key,
      unblockerAccountId: unblocker.accountId,
      draftText: draft.text,
    });
    if (!validation.ok) {
      return { error: draftTokenError(validation.reason) };
    }

    const message = inputOf(payload, 'message');
    if (typeof message === 'string' && message.length > 0) {
      draft = { ...draft, adf: appendParagraph(draft.adf, message) };
      draftText = `${draft.text}\n\n${message}`;
    }

    // Post to the BLOCKER issue (where the work needs to happen), as the user.
    const { id: commentId } = await jira.postComment(blocker.key, draft.adf);

    // Tracking failure must not fail the action: the comment is already live.
    // The SLA comes from the admin settings (48h default).
    const notes = [...plan.notes];
    let tracking = null;
    try {
      let slaHours = DEFAULT_SETTINGS.slaHours;
      try {
        slaHours = (await getSettings(kvs)).slaHours;
      } catch {
        // Settings unreadable: fall back to the default SLA.
      }
      tracking = await trackRequest(kvs, {
        issueKey: plan.issue.key,
        issueId: plan.issue.id,
        blockerKey: blocker.key,
        blockerId: blocker.id,
        unblockerAccountId: unblocker.accountId,
        unblockerName: unblocker.displayName,
        slaHours,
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
      draftText,
      isPartial: plan.isPartial,
      partialReasons: plan.partialReasons,
      notes,
    };
  } catch (err) {
    return handlerError('Could not send the unblock request', err);
  }
}

// ---------------------------------------------------------------------------
// getRequestStatus: "Has my unblock request been answered?"
// ---------------------------------------------------------------------------
// Read-only: reads the tracking record sendUnblockRequest stored in KVS.
// The issue key is normalised first (a lowercase key finds the record
// the send stored), and the invoking user must be able to see the
// issue (checked asUser) before any tracking data is returned. A
// missing record is a normal answer, not an error: it means no request
// was ever sent for this issue, and the response says so honestly
// instead of guessing a status.

export async function getRequestStatus(payload) {
  try {
    const rawKey = resolveIssueKey(payload);
    if (!rawKey) {
      return { error: 'No issue specified. Open an issue in Jira or provide an issueKey.' };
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
      if (err?.name === NEEDS_AUTHENTICATION_ERR) throw err;
      return {
        error:
          `Could not check the request status for ${issueKey}. ` +
          'The issue may not exist, or you may not have permission to see it.',
      };
    }
    const record = await getValidatedTracked(kvs, issueKey, jira, { waiting });
    if (!record) {
      return {
        issueKey,
        tracked: false,
        status: null,
        slaHours: null,
        requestedAt: null,
        escalatedAt: null,
        blockerKey: null,
        unblockerName: null,
        notes: [
          `No unblock request has been sent for ${issueKey} yet, so there is no request status to report.`,
        ],
      };
    }
    return {
      issueKey: record.issueKey,
      tracked: true,
      status: record.status,
      slaHours: record.slaHours,
      requestedAt: record.requestedAt,
      escalatedAt: record.escalatedAt ?? null,
      blockerKey: record.blockerKey,
      unblockerName: record.unblockerName,
      notes: [],
    };
  } catch (err) {
    return handlerError('Could not load request status', err);
  }
}
