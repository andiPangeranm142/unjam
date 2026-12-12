// Issue panel (Custom UI, React 18 + Vite).
//
// All data comes from the resolver; nothing here is hardcoded.
// Honesty rules mirrored from the backend:
// - A partial plan (unreadable blocker, unreadable people signals) is
//   bannered as partial, never shown as an all-clear.
// - Hero, cost, draft, and send all reference the one primary blocker.
// - Every send is preceded by the exact draft text: the top candidate
//   draft is shown in the Draft section, other candidates fetch their
//   draft on click and confirm it inline. Sends carry the confirmation
//   token the resolver issued for that draft.
// - While a request is tracked, both send buttons are disabled and the
//   already-sent state is shown; duplicates are also refused server-side.
import { useEffect, useState } from 'react';
import { getContext, invoke, openIssue } from '../shared/bridge.js';
import { ageText, plural, relativeTime, slaText } from '../shared/format.js';
import {
  Avatar,
  Banner,
  CostImpact,
  CostPill,
  EmptyState,
  ErrorState,
  LoadingButton,
  LoadingState,
  ProgressBar,
  ScoreRing,
  SectionTitle,
  Skeleton,
  StatusLozenge,
} from '../shared/components.jsx';
import './issue-panel.css';

// Score breakdown signals and their max points (must match the resolver).
const SCORE_SIGNALS = [
  { key: 'ownership', label: 'Ownership', max: 35 },
  { key: 'expertise', label: 'Expertise', max: 25 },
  { key: 'availability', label: 'Availability', max: 20 },
  { key: 'familiarity', label: 'Familiarity', max: 10 },
  { key: 'team', label: 'Team', max: 10 },
];

// Cost breakdown signals and their max points (must match the resolver).
const COST_SIGNALS = [
  { key: 'age', label: 'Blocker age', max: 40 },
  { key: 'waiting', label: 'Issues waiting', max: 30 },
  { key: 'deadline', label: 'Deadline pressure', max: 20 },
  { key: 'priority', label: 'Priority', max: 10 },
];

// ---------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------

// Smooth expand/collapse wrapper (grid-rows trick, animates to content height).
function Expandable({ open, children }) {
  return (
    <div className={`uj-expand${open ? ' uj-expand--open' : ''}`}>
      <div className="uj-expand__inner">{children}</div>
    </div>
  );
}

// One labelled mini-bar: "Ownership · 28 / 35" over a progress bar.
// An unreadable factor shows "not read" with an empty bar instead of a
// measured-looking number.
function MiniBar({ label, value, max, unreadable = false }) {
  const points = Number(value) || 0;
  return (
    <div className="uj-mini-bar">
      <div className="uj-row uj-row--spread">
        <span className="uj-small uj-muted">{label}</span>
        {unreadable ? (
          <span className="uj-small uj-muted">not read</span>
        ) : (
          <span className="uj-small uj-num uj-strong">
            {points}
            <span className="uj-muted"> / {max}</span>
          </span>
        )}
      </div>
      <ProgressBar value={unreadable ? 0 : (points / max) * 100} />
    </div>
  );
}

// Partial-data banner: names what could not be read and the remedy for
// graph signals, so a partial ranking is never read as complete.
function PartialBanner({ plan, delay = 0 }) {
  if (!plan?.isPartial) return null;
  return (
    <div className="uj-fade-up" style={{ '--uj-delay': `${delay}ms` }}>
      <Banner appearance="warning" title="Partial data">
        {(plan.partialReasons ?? []).map((reason, index) => (
          <div key={`partial-${index}`}>{reason}</div>
        ))}
        {plan.graphPartial ? (
          <div>
            If this persists, an org admin may need to approve the Teamwork Graph scopes for
            Unjam.
          </div>
        ) : null}
      </Banner>
    </div>
  );
}

// Skeleton layout that mimics the blocked view while the plan loads.
function PlanSkeleton() {
  return (
    <div className="uj-root">
      <div className="uj-stack uj-stack--loose">
        <div className="uj-card uj-card--hero">
          <div className="uj-stack uj-stack--tight">
            <Skeleton width="55%" height={18} />
            <Skeleton width="80%" height={14} />
            <Skeleton width="40%" height={14} />
          </div>
        </div>
        <div className="uj-stack uj-stack--tight">
          <Skeleton width="45%" height={12} />
          {[0, 1].map((index) => (
            <div key={`candidate-skeleton-${index}`} className="uj-card">
              <div className="uj-stack uj-stack--tight">
                <div className="uj-row">
                  <Skeleton width={32} height={32} radius={16} />
                  <Skeleton width="50%" height={14} />
                </div>
                <Skeleton width="100%" height={6} radius={3} />
                <Skeleton width="75%" height={12} />
              </div>
            </div>
          ))}
        </div>
        <div className="uj-stack uj-stack--tight">
          <Skeleton width="35%" height={12} />
          <Skeleton width="100%" height={14} />
          <Skeleton width="90%" height={14} />
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Hero: "Blocked by X" (the primary blocker), cost pill, age/waiting
// summary, expandable cost. Cost and draft describe the same blocker.
// ---------------------------------------------------------------------------

function Hero({ plan, primaryBlocker, summaryParts, delay }) {
  const [expanded, setExpanded] = useState(false);
  const { cost } = plan;
  return (
    <div className="uj-card uj-card--hero uj-fade-up" style={{ '--uj-delay': `${delay}ms` }}>
      <div className="uj-stack uj-stack--tight">
        <h2 className="uj-heading">Blocked by {primaryBlocker.key}</h2>
        <div className="uj-row uj-row--wrap">
          {cost ? <CostPill cost={cost} /> : null}
          {summaryParts.length > 0 ? (
            <span className="uj-small uj-muted">{summaryParts.join(' · ')}</span>
          ) : null}
        </div>
        {cost ? <CostImpact cost={cost} /> : null}
        <p className="uj-small uj-muted" style={{ margin: 0 }}>
          {primaryBlocker.summary}
        </p>
        {plan.otherOpenBlockerCount > 0 ? (
          <p className="uj-small uj-muted" style={{ margin: 0 }}>
            Primary blocker shown. {plan.otherOpenBlockerCount} other open{' '}
            {plural(plan.otherOpenBlockerCount, 'blocker')} in the chain below.
          </p>
        ) : null}
        {cost ? (
          <div>
            <button
              type="button"
              className="uj-link uj-small"
              onClick={() => setExpanded((value) => !value)}
              aria-expanded={expanded}
            >
              {expanded ? '▾ Hide cost breakdown' : '▸ Why this cost'}
            </button>
            <Expandable open={expanded}>
              <div className="uj-breakdown">
                {COST_SIGNALS.map((signal) => (
                  <MiniBar
                    key={signal.key}
                    label={signal.label}
                    value={cost.breakdown?.[signal.key]}
                    max={signal.max}
                  />
                ))}
                {(cost.reasons ?? []).map((reason, index) => (
                  <div key={`cost-reason-${index}`} className="uj-small uj-muted">
                    {reason}
                  </div>
                ))}
              </div>
            </Expandable>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// CandidateCard: avatar + name + score ring, progress bar, reasons,
// expandable "Why this score" breakdown, and the send flow. Clicking
// Send first fetches and shows the exact draft for this candidate;
// posting requires confirming that shown draft.
// ---------------------------------------------------------------------------

function CandidateCard({
  candidate,
  delay,
  sendingAccountId,
  draftLoadingAccountId,
  draftPreview,
  trackingActive,
  onDraft,
  onConfirmSend,
  onCancelDraft,
}) {
  const [expanded, setExpanded] = useState(false);
  const isSending = sendingAccountId === candidate.accountId;
  const isDraftLoading = draftLoadingAccountId === candidate.accountId;
  const preview = draftPreview?.accountId === candidate.accountId ? draftPreview : null;
  const unreadable = new Set(candidate.unreadableFactors ?? []);
  return (
    <div className="uj-card uj-fade-up" style={{ '--uj-delay': `${delay}ms` }}>
      <div className="uj-stack uj-stack--tight">
        <div className="uj-row">
          <Avatar
            accountId={candidate.accountId}
            displayName={candidate.displayName}
            avatarUrl={candidate.avatarUrl}
            size="md"
          />
          <span
            className="uj-strong"
            style={{
              flex: 1,
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {candidate.displayName}
            {candidate.isViewer ? <span className="uj-muted"> (you)</span> : null}
          </span>
          <ScoreRing value={candidate.total} size={48} />
        </div>
        <ProgressBar value={candidate.total} />
        {(candidate.reasons ?? []).map((reason, index) => (
          <div key={`${candidate.accountId}-reason-${index}`} className="uj-small uj-muted">
            {reason}
          </div>
        ))}
        <div>
          <button
            type="button"
            className="uj-link uj-small"
            onClick={() => setExpanded((value) => !value)}
            aria-expanded={expanded}
          >
            {expanded ? '▾ Hide score breakdown' : '▸ Why this score'}
          </button>
          <Expandable open={expanded}>
            <div className="uj-breakdown">
              {SCORE_SIGNALS.map((signal) => (
                <MiniBar
                  key={signal.key}
                  label={signal.label}
                  value={candidate.breakdown?.[signal.key]}
                  max={signal.max}
                  unreadable={unreadable.has(signal.key)}
                />
              ))}
              {unreadable.size > 0 ? (
                <div className="uj-small uj-muted">
                  Factors marked not read could not be measured. Availability uses a neutral
                  estimate in the total; the others score zero.
                </div>
              ) : null}
            </div>
          </Expandable>
        </div>
        {preview ? (
          <div className="uj-stack uj-stack--tight">
            <div className="uj-card uj-card--sunken">
              <p className="uj-draft-text">{preview.text}</p>
            </div>
            <p className="uj-small uj-muted" style={{ margin: 0 }}>
              This will be posted on {preview.blockerKey}, mentioning {candidate.displayName}.
            </p>
            <div className="uj-row">
              <LoadingButton
                appearance="primary"
                isLoading={isSending}
                disabled={sendingAccountId !== null || trackingActive}
                onClick={() => onConfirmSend(candidate, preview)}
              >
                Post request
              </LoadingButton>
              <button
                type="button"
                className="uj-btn uj-btn--subtle"
                disabled={isSending}
                onClick={onCancelDraft}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <LoadingButton
            appearance="primary"
            size="block"
            isLoading={isDraftLoading}
            disabled={sendingAccountId !== null || draftLoadingAccountId !== null || trackingActive}
            onClick={() => onDraft(candidate)}
          >
            {trackingActive ? 'Request already sent' : 'Send request'}
          </LoadingButton>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tracking banner: honest states for waiting, overdue, escalated, and
// follow-up switched off, including the daily-watch cadence when the
// SLA is shorter than the watch interval.
// ---------------------------------------------------------------------------

function TrackingBanner({ tracking, settings, delay }) {
  const followUpEnabled = settings?.followUpEnabled !== false;
  const requestedMs = Date.parse(tracking.requestedAt);
  const deadlineMs = requestedMs + (tracking.slaHours ?? 48) * 60 * 60 * 1000;
  const overdue = !tracking.escalatedAt && Number.isFinite(deadlineMs) && Date.now() > deadlineMs;
  const sentText = `Request sent to ${tracking.unblockerName} ${relativeTime(tracking.requestedAt)} · SLA ${tracking.slaHours}h · `;

  let appearance = 'info';
  let title = 'Request in progress';
  let body;
  if (tracking.escalatedAt) {
    appearance = 'warning';
    title = 'Request escalated';
    body = `${sentText}escalated ${relativeTime(tracking.escalatedAt)}: a follow-up has been posted.`;
  } else if (overdue && followUpEnabled) {
    appearance = 'warning';
    title = 'Request overdue';
    body =
      `${sentText}the SLA has passed with no reply. ` +
      'The daily watch will post a follow-up on its next run.';
  } else if (overdue) {
    appearance = 'warning';
    title = 'Request overdue';
    body =
      `${sentText}the SLA has passed. Automatic follow-up is off in Unjam ` +
      'settings, so no follow-up will be posted.';
  } else if (!followUpEnabled) {
    body = `${sentText}automatic follow-up is off in Unjam settings.`;
  } else {
    body = `${sentText}we'll follow up if there's no reply.`;
    if ((tracking.slaHours ?? 48) < 24) {
      body +=
        ' The watch runs once a day, so the follow-up can land up to a day after the SLA expires.';
    }
  }

  return (
    <div className="uj-fade-up" style={{ '--uj-delay': `${delay}ms` }}>
      <Banner appearance={appearance} title={title}>
        {body}
      </Banner>
    </div>
  );
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

export default function App() {
  const [context, setContext] = useState(null);
  const [contextReady, setContextReady] = useState(false);
  const [contextError, setContextError] = useState(false);
  const [plan, setPlan] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [sendingAccountId, setSendingAccountId] = useState(null);
  const [draftLoadingAccountId, setDraftLoadingAccountId] = useState(null);
  const [draftPreview, setDraftPreview] = useState(null);
  const [success, setSuccess] = useState(null);
  const [sendNotes, setSendNotes] = useState([]);
  const [sendError, setSendError] = useState(null);
  const [refreshWarning, setRefreshWarning] = useState(null);

  const issueKey = context?.extension?.issue?.key;

  const resolveContext = () => {
    setContextReady(false);
    setContextError(false);
    getContext().then(
      (ctx) => {
        setContext(ctx ?? null);
        setContextReady(true);
      },
      () => {
        setContextError(true);
        setContextReady(true);
      },
    );
  };

  useEffect(() => {
    resolveContext();
  }, []);

  const fetchPlan = async (key, { silent = false } = {}) => {
    if (!silent) setLoading(true);
    if (!silent) setError(null);
    try {
      const result = await invoke('getUnblockPlan', { issueKey: key });
      if (result?.error) {
        if (silent && plan) {
          // A failed refresh after a successful send must not replace
          // the panel with a full error state.
          setRefreshWarning('The panel could not refresh. Reopen it to see the latest state.');
        } else {
          setError(result.error);
          setPlan(null);
        }
      } else {
        setPlan(result);
        setRefreshWarning(null);
      }
    } catch (err) {
      if (silent && plan) {
        setRefreshWarning('The panel could not refresh. Reopen it to see the latest state.');
      } else {
        setError(err?.message || 'Something went wrong while loading the unblock plan.');
        setPlan(null);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    if (issueKey) fetchPlan(issueKey);
    // fetchPlan is stable in behaviour; re-fetch only when the issue changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issueKey]);

  // Step 1 of the candidate send flow: fetch and show the exact draft.
  const requestDraft = async (candidate) => {
    if (!plan) return;
    setDraftLoadingAccountId(candidate.accountId);
    setSendError(null);
    setSuccess(null);
    setSendNotes([]);
    try {
      const result = await invoke('getDraft', {
        issueKey: plan.issue.key,
        unblockerAccountId: candidate.accountId,
      });
      if (result?.error) {
        setSendError(result.error);
        if (result.tracking) {
          setPlan((prev) => (prev ? { ...prev, tracking: result.tracking } : prev));
        }
      } else {
        setDraftPreview({
          accountId: candidate.accountId,
          text: result.draftText,
          token: result.draftToken,
          blockerKey: result.blockerKey,
        });
      }
    } catch (err) {
      setSendError(err?.message || 'Something went wrong while drafting the request.');
    } finally {
      setDraftLoadingAccountId(null);
    }
  };

  // Step 2: post the confirmed draft, presenting its token.
  const confirmSend = async (unblocker, preview) => {
    if (!plan) return;
    setSendingAccountId(unblocker.accountId);
    setSendError(null);
    setSuccess(null);
    setSendNotes([]);
    try {
      const result = await invoke('sendRequest', {
        issueKey: plan.issue.key,
        blockerKey: preview.blockerKey,
        unblockerAccountId: unblocker.accountId,
        draftToken: preview.token,
      });
      if (result?.error) {
        setSendError(result.error);
        setDraftPreview(null);
        if (result.tracking) {
          setPlan((prev) => (prev ? { ...prev, tracking: result.tracking } : prev));
        }
        // Resync quietly: the plan may have changed under the draft.
        fetchPlan(plan.issue.key, { silent: true });
      } else {
        const followUpEnabled = plan.settings?.followUpEnabled !== false;
        const sla = followUpEnabled ? slaText(result?.tracking?.slaHours) : '';
        setSuccess(
          sla
            ? `Request sent to ${unblocker.displayName} on ${preview.blockerKey}. ` +
                `We'll follow up if there's no reply within ${sla}.`
            : `Request sent to ${unblocker.displayName} on ${preview.blockerKey}.`,
        );
        setSendNotes(result?.notes ?? []);
        setDraftPreview(null);
        if (result?.tracking) {
          setPlan((prev) => (prev ? { ...prev, tracking: result.tracking } : prev));
        }
        await fetchPlan(plan.issue.key, { silent: true });
      }
    } catch (err) {
      setSendError(err?.message || 'Something went wrong while sending the request.');
    } finally {
      setSendingAccountId(null);
    }
  };

  // Context still resolving.
  if (!contextReady) {
    return (
      <div className="uj-root">
        <LoadingState label="Loading…" />
      </div>
    );
  }

  if (contextError) {
    return (
      <div className="uj-root">
        <ErrorState message="Could not load the issue context." onRetry={resolveContext} />
      </div>
    );
  }

  if (!issueKey) {
    return (
      <div className="uj-root">
        <Banner appearance="danger">
          Could not determine the current issue. Reopen the panel from an issue.
        </Banner>
      </div>
    );
  }

  if (loading && !plan) {
    return <PlanSkeleton />;
  }

  if (error) {
    return (
      <div className="uj-root">
        <ErrorState message={error} onRetry={() => fetchPlan(issueKey)} />
      </div>
    );
  }

  if (!plan) return null;

  if (!plan.isBlocked) {
    if (plan.isPartial) {
      // A blocker could not be read: this is not an all-clear.
      return (
        <div className="uj-root">
          <div className="uj-stack uj-stack--loose">
            <EmptyState
              glyph="!"
              title="Could not check every blocker"
              description="A blocker could not be read, so this issue may still be blocked. This is not an all-clear."
            >
              <button
                type="button"
                className="uj-btn uj-btn--subtle uj-btn--sm"
                onClick={() => fetchPlan(issueKey)}
              >
                Try again
              </button>
            </EmptyState>
            <PartialBanner plan={plan} />
            {plan.notes && plan.notes.length > 0 && (
              <div className="uj-stack uj-stack--tight">
                <div className="uj-small uj-strong uj-muted">Notes</div>
                {plan.notes.map((note, index) => (
                  <div key={`note-${index}`} className="uj-small uj-muted">
                    {note}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      );
    }
    return (
      <div className="uj-root">
        <EmptyState
          glyph="✓"
          title="Nothing blocking this issue"
          description="You're clear. No open issue is blocking this one, so there's nobody to chase."
        />
      </div>
    );
  }

  const primaryBlocker = plan.primaryBlocker ?? plan.openBlockers?.[0] ?? plan.chain?.[0];
  if (!primaryBlocker) {
    // Defensive: isBlocked implies at least one open blocker. If the
    // shape is ever inconsistent, show the partial state, not all-clear.
    return (
      <div className="uj-root">
        <EmptyState
          glyph="!"
          title="Could not check every blocker"
          description="The blocker details could not be loaded, so this issue may still be blocked."
        >
          <button
            type="button"
            className="uj-btn uj-btn--subtle uj-btn--sm"
            onClick={() => fetchPlan(issueKey)}
          >
            Try again
          </button>
        </EmptyState>
      </div>
    );
  }

  const summaryParts = [];
  const blockerAge = ageText(primaryBlocker.created);
  if (blockerAge) summaryParts.push(`blocked for ${blockerAge}`);
  if (typeof primaryBlocker.waitingCount === 'number') {
    summaryParts.push(
      `${primaryBlocker.waitingCount} ${plural(primaryBlocker.waitingCount, 'issue')} waiting`,
    );
  }
  const tracking = plan.tracking;
  const trackingActive = Boolean(tracking);

  // Stagger entrances after the candidate cards, capped so long lists
  // don't push the later sections too far out.
  const chainDelay = Math.min(120 + plan.unblockers.length * 60, 420);
  const draftDelay = chainDelay + 60;
  const trackingDelay = draftDelay + 60;
  const notesDelay = trackingDelay + 60;

  return (
    <div className="uj-root">
      <div className="uj-stack uj-stack--loose">
        {success && (
          <div className="uj-fade-up" style={{ '--uj-delay': '0ms' }}>
            <Banner appearance="success" title="Request sent">
              {success}
            </Banner>
          </div>
        )}
        {sendNotes.length > 0 && (
          <div className="uj-fade-up" style={{ '--uj-delay': '0ms' }}>
            <Banner appearance="warning" title="Sent, with a problem">
              {sendNotes.map((note, index) => (
                <div key={`send-note-${index}`}>{note}</div>
              ))}
            </Banner>
          </div>
        )}
        {sendError && (
          <div className="uj-fade-up" style={{ '--uj-delay': '0ms' }}>
            <Banner appearance="danger">{sendError}</Banner>
          </div>
        )}
        {refreshWarning && (
          <div className="uj-fade-up" style={{ '--uj-delay': '0ms' }}>
            <Banner appearance="warning">{refreshWarning}</Banner>
          </div>
        )}

        <PartialBanner plan={plan} />

        <Hero plan={plan} primaryBlocker={primaryBlocker} summaryParts={summaryParts} delay={0} />

        <div className="uj-stack uj-stack--tight">
          <div className="uj-fade-up" style={{ '--uj-delay': '60ms' }}>
            <SectionTitle>Who can unblock this</SectionTitle>
          </div>
          {plan.unblockers.length === 0 ? (
            <div className="uj-stack uj-stack--tight uj-fade-up" style={{ '--uj-delay': '120ms' }}>
              <p className="uj-small uj-muted" style={{ margin: 0 }}>
                No unblocker candidate was found. The blocker may be unassigned with no recent
                contributors or similar resolved work.
              </p>
              <p className="uj-small uj-muted" style={{ margin: 0 }}>
                Next step: open {primaryBlocker.key} and assign an owner, or ask its reporter who
                owns the blocking work, then reload this panel.
              </p>
              <div>
                <button
                  type="button"
                  className="uj-btn uj-btn--subtle uj-btn--sm"
                  onClick={() => openIssue(primaryBlocker.key)}
                >
                  Open {primaryBlocker.key}
                </button>
              </div>
            </div>
          ) : (
            plan.unblockers.map((candidate, index) => (
              <CandidateCard
                key={candidate.accountId}
                candidate={candidate}
                delay={120 + index * 60}
                sendingAccountId={sendingAccountId}
                draftLoadingAccountId={draftLoadingAccountId}
                draftPreview={draftPreview}
                trackingActive={trackingActive}
                onDraft={requestDraft}
                onConfirmSend={confirmSend}
                onCancelDraft={() => setDraftPreview(null)}
              />
            ))
          )}
        </div>

        <div className="uj-stack uj-stack--tight uj-fade-up" style={{ '--uj-delay': `${chainDelay}ms` }}>
          <SectionTitle>Blocker chain</SectionTitle>
          <div className="uj-card">
            <div className="uj-stack uj-stack--tight">
              {plan.chain.map((node) => {
                const nodeAge = ageText(node.created);
                const details = [];
                if (nodeAge) details.push(nodeAge);
                details.push(node.assignee ? node.assignee.displayName : 'Unassigned');
                if (node.depth > 1) details.push(`${node.depth} hops away`);
                if (node.key === primaryBlocker.key) details.push('primary blocker');
                return (
                  <div key={node.key} className="uj-row uj-row--wrap">
                    <button type="button" className="uj-link" onClick={() => openIssue(node.key)}>
                      {node.key}
                    </button>
                    <StatusLozenge status={node.status} statusCategory={node.statusCategory} />
                    <span className="uj-small uj-muted">{details.join(' · ')}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {plan.draft && plan.unblockers.length > 0 && (
          <div
            className="uj-stack uj-stack--tight uj-fade-up"
            style={{ '--uj-delay': `${draftDelay}ms` }}
          >
            <SectionTitle>Draft request</SectionTitle>
            <div className="uj-card uj-card--sunken">
              <p className="uj-draft-text">{plan.draft.text}</p>
            </div>
            <p className="uj-small uj-muted" style={{ margin: 0 }}>
              This will be posted on {primaryBlocker.key}, mentioning{' '}
              {plan.unblockers[0].displayName}.
            </p>
            <div>
              <LoadingButton
                appearance="primary"
                isLoading={sendingAccountId === plan.unblockers[0].accountId}
                disabled={sendingAccountId !== null || trackingActive}
                onClick={() =>
                  confirmSend(plan.unblockers[0], {
                    text: plan.draft.text,
                    token: plan.draft.token,
                    blockerKey: primaryBlocker.key,
                  })
                }
              >
                {trackingActive ? 'Request already sent' : 'Post request'}
              </LoadingButton>
            </div>
          </div>
        )}

        {tracking && (
          <TrackingBanner tracking={tracking} settings={plan.settings} delay={trackingDelay} />
        )}

        {plan.notes && plan.notes.length > 0 && (
          <div
            className="uj-stack uj-stack--tight uj-fade-up"
            style={{ '--uj-delay': `${notesDelay}ms` }}
          >
            <div className="uj-small uj-strong uj-muted">Notes</div>
            {plan.notes.map((note, index) => (
              <div key={`note-${index}`} className="uj-small uj-muted">
                {note}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
