#!/usr/bin/env node
/**
 * smoke.mjs - end-to-end smoke test for Unjam (no browser, no Forge runtime).
 *
 * One full journey in a single process, using the real production modules
 * and the shared test fakes (test/helpers.js), with a fake Jira client
 * seeded from the ORB demo scenario in docs/DEMO_DATA.md:
 *
 *   1. buildUnblockPlan for ORB-42: chain and top unblocker are correct.
 *   2. buildProjectBlocks for ORB: rows are sorted by cost, and the
 *      reporter fallback is used for the unassigned blocker ORB-27.
 *   3. Draft an unblock request with the real buildDraft.
 *   4. Send it the same way the resolver does: post the comment, then
 *      trackRequest with the 48h SLA.
 *   5. Run the daily watch past the SLA: exactly one escalation, and a
 *      second run sends no duplicate.
 *   6. getRequestStatus (the real handler from src/index.js) reports
 *      waiting after step 4 and escalated after step 5.
 *
 * Forge note: src/index.js imports @forge/kvs, which cannot run outside
 * the Forge runtime. The resolve hook in smoke-hooks.mjs redirects that
 * specifier to the Map-backed fake in smoke-kvs.mjs, so the real handler
 * runs against the same store trackRequest writes to. The smoke script
 * itself never imports @forge/api, @forge/resolver, or @forge/kvs. The
 * send step does not call the resolver handler itself: that handler
 * builds a live Forge Jira client (asUser), which needs the Forge
 * runtime. Instead it performs the exact steps the resolver performs
 * (buildDraft, postComment, trackRequest) with the same modules.
 *
 * Exit code 0 when every check passes, 1 otherwise.
 */

import { register } from 'node:module';
import { buildProjectBlocks, buildUnblockPlan } from '../src/lib/plan.js';
import { buildDraft } from '../src/lib/draft.js';
import { daysBetween } from '../src/lib/scoring.js';
import { getTracked, trackRequest } from '../src/lib/tracking.js';
import { runWatch } from '../src/lib/watch.js';
import { workItemAri } from '../src/lib/twg.js';
import { FakeJira, FakeTwg, blocksLink, makeIssue, makePerson } from '../test/helpers.js';
import { kvs } from './smoke-kvs.mjs';

// Register the hook before importing src/index.js, so its @forge/kvs
// import resolves to the same Map-backed fake used by trackRequest below.
register('./smoke-hooks.mjs', import.meta.url);
const { getRequestStatus } = await import('../src/index.js');

// Fixed clock: day 0 is 2026-12-08, matching the relative ages and due
// dates in docs/DEMO_DATA.md.
const NOW = new Date('2026-12-08T00:00:00.000Z');
const CLOUD_ID = 'cloud-1';
const SEND_AT = new Date('2026-12-08T09:00:00.000Z');
const PAST_SLA = new Date('2026-12-11T09:00:00.000Z'); // 72h after send, past the 48h SLA
const SLA_DEADLINE = '2026-12-10T09:00:00.000Z';

const failures = [];
let checks = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (pass) {
    console.log(`[PASS] ${name}`);
  } else {
    failures.push(name);
    console.log(`[FAIL] ${name}${detail ? ` - ${detail}` : ''}`);
  }
}

function eq(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function adfText(adfBody) {
  return JSON.stringify(adfBody ?? {});
}

function countEscalations(jira) {
  return jira.comments.filter(
    (c) => c.issueKey === 'ORB-31' && adfText(c.adfBody).includes('following up on ORB-42'),
  ).length;
}

async function main() {
  const maya = makePerson('u-maya', 'Maya Chen');
  const priya = makePerson('u-priya', 'Priya Nair');
  const jonas = makePerson('u-jonas', 'Jonas Weber');
  const sofia = makePerson('u-sofia', 'Sofia Marino');

  const issues = [
    makeIssue({
      key: 'ORB-45',
      summary: 'Release 4.2 to the App Store',
      status: 'To Do',
      priority: 'High',
      assignee: maya,
      reporter: sofia,
      created: '2026-12-06T00:00:00.000Z',
      duedate: '2026-12-13',
      labels: ['release'],
      issueLinks: [blocksLink('ORB-42')],
    }),
    makeIssue({
      key: 'ORB-42',
      summary: 'Checkout crashes on iOS 19 when applying promo codes',
      status: 'In Progress',
      priority: 'Highest',
      assignee: maya,
      reporter: sofia,
      created: '2026-12-04T00:00:00.000Z',
      duedate: '2026-12-11',
      labels: ['ios'],
      issueLinks: [blocksLink('ORB-31')],
    }),
    makeIssue({
      key: 'ORB-31',
      summary: 'Payments API returns rate-limit errors under load',
      status: 'In Progress',
      priority: 'High',
      assignee: priya,
      reporter: maya,
      created: '2026-12-02T00:00:00.000Z',
      duedate: '2026-12-12',
      labels: ['payments'],
      issueLinks: [],
    }),
    makeIssue({
      key: 'ORB-38',
      summary: 'Add Apple Pay as a checkout option',
      status: 'To Do',
      priority: 'Medium',
      assignee: jonas,
      reporter: maya,
      created: '2026-12-05T00:00:00.000Z',
      duedate: '2026-12-18',
      labels: ['payments'],
      issueLinks: [blocksLink('ORB-31'), blocksLink('ORB-27')],
    }),
    makeIssue({
      key: 'ORB-27',
      summary: 'Legal approval for new payment terms',
      status: 'To Do',
      priority: 'Medium',
      assignee: null,
      reporter: jonas,
      created: '2026-11-26T00:00:00.000Z',
      duedate: '2026-12-06',
      labels: ['legal'],
      issueLinks: [],
    }),
  ];

  const jira = new FakeJira(issues);
  jira.waitingCounts.set('ORB-31', 2); // ORB-42 and ORB-38 wait on it
  jira.waitingCounts.set('ORB-42', 1); // ORB-45 waits on it
  jira.waitingCounts.set('ORB-27', 1); // ORB-38 waits on it
  jira.resolvedSimilar = [
    {
      key: 'ORB-20',
      summary: 'Payments timeout on retry',
      assignee: priya,
      resolved: '2026-12-05T00:00:00.000Z',
      updated: '2026-12-05T00:00:00.000Z',
    },
  ];

  const teamMobile = [{ id: 'team-mobile', displayName: 'Orbit Mobile' }];
  const twg = new FakeTwg({
    commenters: {
      [workItemAri(CLOUD_ID, '10031')]: [
        { accountId: 'u-priya', displayName: 'Priya Nair', count: 3, lastAt: '2026-12-07T10:00:00.000Z' },
      ],
      [workItemAri(CLOUD_ID, '10042')]: [],
    },
    assignedWork: {
      'u-priya': [{ key: 'ORB-99', summary: 'One thing', status: 'In Progress', webUrl: null }],
      'u-maya': [1, 2, 3].map((n) => ({
        key: `ORB-9${n}`,
        summary: `Busy ${n}`,
        status: 'In Progress',
        webUrl: null,
      })),
    },
    teams: {
      'u-maya': teamMobile,
      'u-priya': teamMobile,
      'u-jonas': teamMobile,
      'u-sofia': teamMobile,
    },
  });

  // Step 1: plan for ORB-42.
  const plan = await buildUnblockPlan({ jira, twg }, 'ORB-42', { cloudId: CLOUD_ID, now: NOW });
  check('1. ORB-42 is blocked', plan.isBlocked === true, `isBlocked=${plan.isBlocked}`);
  check(
    '1. chain is ORB-31 at depth 1',
    eq(plan.chain.map((n) => [n.key, n.depth]), [['ORB-31', 1]]),
    JSON.stringify(plan.chain.map((n) => [n.key, n.depth])),
  );
  check(
    '1. top unblocker is Priya Nair',
    plan.unblockers[0]?.accountId === 'u-priya' && plan.unblockers[0]?.displayName === 'Priya Nair',
    `top=${plan.unblockers[0]?.displayName ?? 'none'}`,
  );
  check('1. Priya scores 79', plan.unblockers[0]?.total === 79, `total=${plan.unblockers[0]?.total}`);
  check(
    '1. Maya Chen is second',
    plan.unblockers[1]?.accountId === 'u-maya',
    `second=${plan.unblockers[1]?.displayName ?? 'none'}`,
  );
  check(
    '1. block cost is 55 (High)',
    plan.cost?.total === 55 && plan.cost?.label === 'High',
    `cost=${JSON.stringify(plan.cost)}`,
  );
  check(
    '1. cost breakdown matches the DEMO_DATA model',
    eq(plan.cost?.breakdown, { age: 15, waiting: 16, deadline: 14, priority: 10 }),
    JSON.stringify(plan.cost?.breakdown),
  );
  check(
    '1. plan draft names Priya, ORB-42, and ORB-31',
    plan.draft?.text.includes('@Priya Nair') &&
      plan.draft?.text.includes('ORB-42') &&
      plan.draft?.text.includes('ORB-31'),
    plan.draft?.text ?? 'no draft',
  );

  // Step 2: project board for ORB.
  const board = await buildProjectBlocks({ jira }, 'ORB', { now: NOW });
  check('2. board covers 5 open issues', board.totalOpen === 5, `totalOpen=${board.totalOpen}`);
  check(
    '2. board has 4 rows for 3 blocked issues (ORB-38 has two blockers)',
    board.blocks.length === 4 && new Set(board.blocks.map((b) => b.issue.key)).size === 3,
    `rows=${board.blocks.length}, issues=${[...new Set(board.blocks.map((b) => b.issue.key))].join(', ')}`,
  );
  check(
    '2. rows are sorted by cost, highest first',
    eq(board.blocks.map((b) => b.cost.total), [55, 44, 44, 42]),
    JSON.stringify(board.blocks.map((b) => [b.issue.key, b.blocker.key, b.cost.total])),
  );
  check(
    '2. first row is ORB-42 blocked by ORB-31 with top unblocker Priya',
    board.blocks[0].issue.key === 'ORB-42' &&
      board.blocks[0].blocker.key === 'ORB-31' &&
      board.blocks[0].topUnblocker?.displayName === 'Priya Nair' &&
      board.blocks[0].topUnblockerSource === 'assignee',
    JSON.stringify({
      issue: board.blocks[0].issue.key,
      blocker: board.blocks[0].blocker.key,
      top: board.blocks[0].topUnblocker?.displayName,
      source: board.blocks[0].topUnblockerSource,
    }),
  );
  const legalRow = board.blocks.find((b) => b.issue.key === 'ORB-38' && b.blocker.key === 'ORB-27');
  check(
    '2. ORB-38 blocked by unassigned ORB-27 falls back to reporter Jonas Weber',
    legalRow?.topUnblocker?.displayName === 'Jonas Weber' && legalRow?.topUnblockerSource === 'reporter',
    JSON.stringify({
      top: legalRow?.topUnblocker?.displayName ?? null,
      source: legalRow?.topUnblockerSource ?? null,
    }),
  );

  // Step 3: draft the request (rebuilt the way the send path rebuilds it).
  const top = plan.unblockers[0];
  const nearest = plan.openBlockers[0];
  const draft = buildDraft({
    waitingIssue: plan.issue,
    blocker: nearest,
    unblocker: top,
    cost: plan.cost,
    ageDays: daysBetween(nearest.created, NOW),
    waitingCount: nearest.waitingCount ?? null,
  });
  check(
    '3. draft names Priya and both issues with the 6-day wait and 2 waiting',
    draft.text.includes('@Priya Nair') &&
      draft.text.includes('ORB-42') &&
      draft.text.includes('ORB-31') &&
      draft.text.includes('Blocked for 6 days') &&
      draft.text.includes('2 issues waiting'),
    draft.text,
  );
  const mention = draft.adf.content[0].content.find((n) => n.type === 'mention');
  check(
    '3. draft ADF mentions Priya by account id',
    eq(mention?.attrs, { id: 'u-priya', text: '@Priya Nair' }),
    JSON.stringify(mention?.attrs),
  );

  // Step 4: send (resolver sendRequest steps: post comment, then track).
  const { id: commentId } = await jira.postComment(nearest.key, draft.adf);
  check(
    '4. request comment posted to the blocker ORB-31',
    Boolean(commentId) && jira.comments.some((c) => c.issueKey === 'ORB-31'),
    `commentId=${commentId ?? 'none'}`,
  );
  const record = await trackRequest(kvs, {
    issueKey: plan.issue.key,
    issueId: plan.issue.id,
    blockerKey: nearest.key,
    blockerId: nearest.id,
    unblockerAccountId: top.accountId,
    unblockerName: top.displayName,
    requestedAt: SEND_AT.toISOString(),
    slaHours: 48,
  });
  check(
    '4. tracking record is waiting with a 48h SLA',
    record.status === 'waiting' && record.slaHours === 48 && record.escalatedAt === null,
    JSON.stringify(record),
  );
  check(
    '4. tracking record is readable back',
    (await getTracked(kvs, 'ORB-42'))?.issueKey === 'ORB-42',
    'getTracked returned nothing',
  );
  check(
    '4. SLA deadline is 2026-12-10T09:00:00.000Z',
    new Date(Date.parse(record.requestedAt) + record.slaHours * 60 * 60 * 1000).toISOString() === SLA_DEADLINE,
    `deadline=${new Date(Date.parse(record.requestedAt) + record.slaHours * 60 * 60 * 1000).toISOString()}`,
  );

  // Step 6a: status is waiting before the watch runs.
  const before = await getRequestStatus({ issueKey: 'ORB-42' });
  check(
    '6. getRequestStatus reports waiting before the watch runs',
    before.tracked === true &&
      before.status === 'waiting' &&
      before.slaHours === 48 &&
      before.requestedAt === SEND_AT.toISOString() &&
      before.escalatedAt === null &&
      before.blockerKey === 'ORB-31' &&
      before.unblockerName === 'Priya Nair',
    JSON.stringify(before),
  );
  const neverSent = await getRequestStatus({ issueKey: 'ORB-45' });
  check(
    '6. getRequestStatus is honest about a visible issue with no request',
    neverSent.tracked === false && neverSent.status === null,
    JSON.stringify(neverSent),
  );
  const unseen = await getRequestStatus({ issueKey: 'ORB-99' });
  check(
    '6. getRequestStatus reveals nothing about an issue the user cannot see',
    Boolean(unseen.error) && unseen.tracked === undefined,
    JSON.stringify(unseen),
  );

  // Step 5: watch run past the SLA, then a second run.
  const commentsBefore = jira.comments.length;
  const escalationsBefore = countEscalations(jira);
  const firstRun = await runWatch({ jira, storage: kvs, now: PAST_SLA, triggeredBy: 'manual' });
  check(
    '5. first watch run escalates exactly one request',
    firstRun.checked === 1 && firstRun.escalated === 1 && firstRun.errors === 0,
    JSON.stringify(firstRun),
  );
  check(
    '5. exactly one escalation comment was posted to ORB-31',
    countEscalations(jira) === escalationsBefore + 1,
    `escalations=${countEscalations(jira)}`,
  );
  const secondRun = await runWatch({ jira, storage: kvs, now: PAST_SLA, triggeredBy: 'manual' });
  check(
    '5. second watch run sends no duplicate escalation',
    secondRun.escalated === 0 && jira.comments.length === commentsBefore + 1,
    JSON.stringify(secondRun),
  );

  // Step 6b: status is escalated after the watch runs.
  const after = await getRequestStatus({ issueKey: 'ORB-42' });
  check(
    '6. getRequestStatus reports escalated after the watch runs',
    after.tracked === true &&
      after.status === 'escalated' &&
      after.escalatedAt === PAST_SLA.toISOString(),
    JSON.stringify(after),
  );
}

try {
  await main();
} catch (err) {
  failures.push(`unexpected error: ${err?.message ?? String(err)}`);
  console.log(`[FAIL] unexpected error - ${err?.stack ?? err?.message ?? String(err)}`);
}

const passed = checks - failures.length;
console.log(`\nSmoke: ${passed} passed, ${failures.length} failed, ${checks} total.`);
if (failures.length > 0) {
  console.log('Smoke FAILED.');
  process.exit(1);
}
console.log('Smoke PASSED: ORB-42 planned, drafted, sent, escalated once, and reported correctly.');
process.exit(0);
