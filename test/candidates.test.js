import { buildCandidates } from '../src/lib/candidates.js';
import { workItemAri } from '../src/lib/twg.js';
import { FakeJira, FakeTwg, blocksLink, makeIssue, makePerson } from './helpers.js';

const NOW = new Date('2026-11-14T00:00:00.000Z');
const CLOUD_ID = 'cloud-1';

const maya = makePerson('u-maya', 'Maya Chen');
const jonas = makePerson('u-jonas', 'Jonas Weber');
const priya = makePerson('u-priya', 'Priya Nair');
const sofia = makePerson('u-sofia', 'Sofia Marino');
const daniel = makePerson('u-daniel', 'Daniel Okafor');
const expert = makePerson('u-expert', 'Elena Expert');

// Waiting issue ORB-45 <- ORB-31 (depth 1) <- ORB-27 (depth 2).
function setup({ twgOptions = {}, resolvedSimilar = [], failResolved = false } = {}) {
  const waiting = makeIssue({
    key: 'ORB-45',
    reporter: maya,
    assignee: jonas,
    issueLinks: [blocksLink('ORB-31')],
  });
  const chain = [
    {
      ...makeIssue({ key: 'ORB-31', assignee: priya, reporter: sofia, issueLinks: [blocksLink('ORB-27')] }),
      depth: 1,
      waitingCount: 3,
      blockedByKeys: ['ORB-27'],
    },
    {
      ...makeIssue({ key: 'ORB-27', assignee: daniel, reporter: maya, issueLinks: [] }),
      depth: 2,
      waitingCount: 1,
      blockedByKeys: [],
    },
  ];
  const jira = new FakeJira([waiting, chain[0], chain[1]]);
  jira.resolvedSimilar = resolvedSimilar;
  jira.failResolved = failResolved;

  const ari45 = workItemAri(CLOUD_ID, waiting.id);
  const ari31 = workItemAri(CLOUD_ID, chain[0].id);
  const twg = new FakeTwg({
    commenters: {
      [ari31]: [
        { accountId: 'u-priya', displayName: 'Priya Nair', count: 3, lastAt: '2026-11-12T10:00:00.000Z' },
      ],
      [ari45]: [
        { accountId: 'u-expert', displayName: 'Elena Expert', count: 1, lastAt: '2026-11-12T10:00:00.000Z' },
      ],
    },
    assignedWork: {
      'u-priya': [{ key: 'ORB-99', status: 'In Progress' }],
      'u-daniel': Array.from({ length: 7 }, (_, i) => ({
        key: `ORB-9${i}`, status: 'In Progress',
      })),
      'u-sofia': [{ key: 'ORB-98', status: 'Done' }],
      'u-maya': [
        { key: 'ORB-97', status: 'In Progress' },
        { key: 'ORB-96', status: 'In Progress' },
      ],
      'u-expert': [{ key: 'ORB-95', status: 'In Progress' }],
    },
    teams: {
      'u-maya': [{ id: 'team-mobile' }],
      'u-jonas': [{ id: 'team-backend' }],
      'u-priya': [{ id: 'team-mobile' }],
      'u-sofia': [{ id: 'team-legal' }],
      'u-daniel': [{ id: 'team-legal' }],
      'u-expert': [{ id: 'team-design' }],
    },
    ...twgOptions,
  });
  return { jira, twg, waiting, chain };
}

function byId(candidates, accountId) {
  return candidates.find((c) => c.accountId === accountId);
}

describe('buildCandidates', () => {
  test('merges ownership, familiarity and expertise signals for one person (dedup)', async () => {
    const { jira, twg, waiting, chain } = setup({
      resolvedSimilar: [
        // Priya resolved a similar issue 74 days ago (weight 0.6 -> value 10).
        makeIssue({ key: 'ORB-10', assignee: priya, resolved: '2026-09-01T00:00:00.000Z', statusCategory: 'done' }),
        // The expert resolved two similar issues 4 days ago (weight 1.0 each -> value 32).
        makeIssue({ key: 'ORB-11', assignee: expert, resolved: '2026-11-10T00:00:00.000Z', statusCategory: 'done' }),
        makeIssue({ key: 'ORB-12', assignee: expert, resolved: '2026-11-10T00:00:00.000Z', statusCategory: 'done' }),
      ],
    });

    const { candidates, notes } = await buildCandidates(
      { jira, twg },
      { issue: waiting, chain, cloudId: CLOUD_ID },
      { now: NOW },
    );
    expect(notes).toEqual([]);

    // Priya appears once despite being blocker assignee + commenter + expert.
    const priyas = candidates.filter((c) => c.accountId === 'u-priya');
    expect(priyas).toHaveLength(1);
    const p = priyas[0];
    expect(p.signals.ownership).toEqual({ value: 100, source: 'Assignee of ORB-31 (depth 1)' });
    expect(p.signals.expertise.value).toBe(10);
    expect(p.signals.availability).toEqual({ value: 100, source: '1 open item assigned' });
    expect(p.signals.familiarity.value).toBe(100);
    expect(p.signals.team.value).toBe(100);
    expect(p.reasons).toEqual(expect.arrayContaining([
      'Owns the blocking issue ORB-31',
      'Resolved 1 similar issue',
      'Only 1 open item right now',
      'Commented on this blocker yesterday',
      'Same team as the reporter',
    ]));

    const e = byId(candidates, 'u-expert');
    expect(e.signals.ownership.value).toBe(0);
    expect(e.signals.expertise.value).toBe(32);
    expect(e.signals.familiarity.value).toBe(60); // 1 comment
    expect(e.reasons).toContain('Resolved 2 similar issues');
  });

  test('ownership values follow the role/depth scale', async () => {
    const { jira, twg, waiting, chain } = setup();
    const { candidates } = await buildCandidates(
      { jira, twg },
      { issue: waiting, chain, cloudId: CLOUD_ID },
      { now: NOW },
    );
    expect(byId(candidates, 'u-priya').signals.ownership.value).toBe(100); // assignee, depth 1
    expect(byId(candidates, 'u-sofia').signals.ownership.value).toBe(63); // reporter, depth 1
    expect(byId(candidates, 'u-daniel').signals.ownership.value).toBe(57); // assignee, depth 2
    expect(byId(candidates, 'u-maya').signals.ownership.value).toBe(34); // reporter, depth 2
  });

  test('availability follows the open-count scale', async () => {
    const { jira, twg, waiting, chain } = setup();
    const { candidates } = await buildCandidates(
      { jira, twg },
      { issue: waiting, chain, cloudId: CLOUD_ID },
      { now: NOW },
    );
    expect(byId(candidates, 'u-priya').signals.availability.value).toBe(100); // 1 open
    expect(byId(candidates, 'u-daniel').signals.availability.value).toBe(40); // 7 open
    expect(byId(candidates, 'u-sofia').signals.availability.value).toBe(100); // 0 open
  });

  test('team proximity: same team as reporter = 100, as blocker assignee = 60, self excluded', async () => {
    const { jira, twg, waiting, chain } = setup();
    const { candidates } = await buildCandidates(
      { jira, twg },
      { issue: waiting, chain, cloudId: CLOUD_ID },
      { now: NOW },
    );
    // Priya shares Mobile with the waiting reporter (Maya).
    expect(byId(candidates, 'u-priya').signals.team.value).toBe(100);
    // Sofia shares Legal with blocker assignee Daniel.
    expect(byId(candidates, 'u-sofia').signals.team.value).toBe(60);
    expect(byId(candidates, 'u-sofia').reasons).toContain('Same team as the blocker assignee');
    // Daniel must not score team points for sharing a team with himself.
    expect(byId(candidates, 'u-daniel').signals.team.value).toBe(0);
    // Maya shares Mobile with blocker assignee Priya, so she scores 60 —
    // and the fact that it is 60, not 100, proves the reporter-self match
    // did not fire (without self-exclusion she would share a team with
    // the waiting reporter: herself).
    expect(byId(candidates, 'u-maya').signals.team.value).toBe(60);
    expect(byId(candidates, 'u-maya').signals.team.source).toBe('Same team as the assignee of the blocking issue');
  });

  test('an unreadable workload falls back to the neutral value with a note', async () => {
    const { jira, twg, waiting, chain } = setup({
      twgOptions: { fail: { assignedWork: new Set(['u-priya']) } },
    });
    const { candidates, notes } = await buildCandidates(
      { jira, twg },
      { issue: waiting, chain, cloudId: CLOUD_ID },
      { now: NOW },
    );
    expect(byId(candidates, 'u-priya').signals.availability).toEqual({
      value: 50,
      source: 'Workload could not be read',
      unreadable: true,
    });
    expect(notes.some((n) => n.includes('Workload could not be read'))).toBe(true);
    expect(notes.some((n) => n.includes('u-priya'))).toBe(false);
    // Other candidates are unaffected.
    expect(byId(candidates, 'u-daniel').signals.availability.value).toBe(40);
  });

  test('without a cloudId, comment history is skipped with a note', async () => {
    const { jira, twg, waiting, chain } = setup();
    const { candidates, notes } = await buildCandidates(
      { jira, twg },
      { issue: waiting, chain, cloudId: null },
      { now: NOW },
    );
    expect(notes).toContain('Comment history could not be read because the site id is unavailable.');
    // The expert only exists via comments, so they disappear without TWG comments.
    expect(byId(candidates, 'u-expert')).toBeUndefined();
    // Blocker owners are still found from Jira alone.
    expect(byId(candidates, 'u-priya')).toBeDefined();
    expect(byId(candidates, 'u-priya').signals.familiarity.value).toBe(0);
  });

  test('a failed similar-issues lookup is noted, not fatal', async () => {
    const { jira, twg, waiting, chain } = setup({ failResolved: true });
    const { candidates, notes } = await buildCandidates(
      { jira, twg },
      { issue: waiting, chain, cloudId: CLOUD_ID },
      { now: NOW },
    );
    expect(notes.some((n) => n.includes('Similar resolved issues could not be read'))).toBe(true);
    expect(byId(candidates, 'u-priya').signals.expertise.value).toBe(0);
    expect(candidates.length).toBeGreaterThan(0);
  });

  test('candidates without an accountId are skipped', async () => {
    const { jira, twg, waiting, chain } = setup();
    chain[0].reporter = { accountId: null, displayName: 'Ghost' };
    const { candidates } = await buildCandidates(
      { jira, twg },
      { issue: waiting, chain, cloudId: CLOUD_ID },
      { now: NOW },
    );
    expect(candidates.every((c) => c.accountId)).toBe(true);
    expect(byId(candidates, 'u-sofia')).toBeUndefined();
  });

  test('returns every candidate; the cap is applied after scoring in plan.js', async () => {
    const { jira, twg, waiting, chain } = setup({
      resolvedSimilar: Array.from({ length: 8 }, (_, i) => makeIssue({
        key: `ORB-2${i}`,
        assignee: makePerson(`u-extra-${i}`, `Extra ${i}`),
        resolved: '2026-11-10T00:00:00.000Z',
        statusCategory: 'done',
      })),
    });
    const { candidates } = await buildCandidates(
      { jira, twg },
      { issue: waiting, chain, cloudId: CLOUD_ID },
      { now: NOW },
    );
    // 5 known people + 8 experts: nobody is cut by discovery order here.
    expect(candidates).toHaveLength(13);
  });

  test('empty workload rows are unreadable, never a measured zero', async () => {
    const { jira, twg, waiting, chain } = setup({
      twgOptions: { assignedWork: {} },
    });
    const { candidates, notes, unreadableSignals } = await buildCandidates(
      { jira, twg },
      { issue: waiting, chain, cloudId: CLOUD_ID },
      { now: NOW },
    );
    const priya = byId(candidates, 'u-priya');
    expect(priya.signals.availability).toEqual({
      value: 50,
      source: 'Workload could not be read',
      unreadable: true,
    });
    // The measured-zero claim must not appear from empty rows.
    expect(priya.reasons).not.toContain('No open items right now');
    expect(unreadableSignals).toContain('workload');
    expect(notes.some((n) => n.includes('neutral estimate'))).toBe(true);
  });

  test('rows that are all Done are a measured zero open items', async () => {
    const { jira, twg, waiting, chain } = setup();
    const { candidates } = await buildCandidates(
      { jira, twg },
      { issue: waiting, chain, cloudId: CLOUD_ID },
      { now: NOW },
    );
    // Sofia has one Done item in the fixture: readable rows, zero open.
    expect(byId(candidates, 'u-sofia').signals.availability).toEqual({
      value: 100,
      source: '0 open items assigned',
    });
    expect(byId(candidates, 'u-sofia').reasons).toContain('No open items right now');
  });

  test('empty readable team rows are a measured no-team state, not partial data', async () => {
    // Fresh site: the graph read succeeds and nobody belongs to a team
    // yet. That must not mark team fit unreadable or the plan partial.
    const { jira, twg, waiting, chain } = setup({
      twgOptions: { teams: {} },
    });
    const { candidates, notes, unreadableSignals } = await buildCandidates(
      { jira, twg },
      { issue: waiting, chain, cloudId: CLOUD_ID },
      { now: NOW },
    );
    expect(unreadableSignals).not.toContain('team membership');
    expect(notes.some((n) => n.includes('Team membership could not be read'))).toBe(false);
    expect(byId(candidates, 'u-priya').signals.team).toEqual({
      value: 0,
      source: 'Not in any team yet',
    });
  });

  test('a failed team read stays unreadable and partial', async () => {
    const { jira, twg, waiting, chain } = setup({
      twgOptions: { fail: { teams: new Set(['u-priya', 'u-maya', 'u-jonas']) } },
    });
    const { candidates, notes, unreadableSignals } = await buildCandidates(
      { jira, twg },
      { issue: waiting, chain, cloudId: CLOUD_ID },
      { now: NOW },
    );
    expect(unreadableSignals).toContain('team membership');
    expect(byId(candidates, 'u-priya').signals.team).toEqual({
      value: 0,
      source: 'Team info could not be read',
      unreadable: true,
    });
    expect(notes.some((n) => n.includes('Team membership could not be read'))).toBe(true);
  });
});
