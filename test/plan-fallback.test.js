// Top-unblocker fallback tests (ITEM 6).
// The board shows a person to ask for every blocked row without any
// Teamwork Graph call: the blocker's assignee first, then its reporter
// when the blocker has no owner. The source is reported alongside the
// person so the UI can label a reporter fallback honestly.
import { buildProjectBlocks } from '../src/lib/plan.js';
import { FakeJira, FakeTwg, blocksLink, makeIssue, makePerson } from './helpers.js';

const NOW = new Date('2026-11-14T00:00:00.000Z');
const priya = makePerson('u-priya', 'Priya Nair');
const jonas = makePerson('u-jonas', 'Jonas Weber');
const sofia = makePerson('u-sofia', 'Sofia Marino');

function boardFor(blocker) {
  const waiting = makeIssue({
    key: 'ORB-38',
    summary: 'Add Apple Pay as a checkout option',
    issueLinks: [blocksLink(blocker.key)],
  });
  const jira = new FakeJira([waiting, blocker]);
  return buildProjectBlocks({ jira, twg: new FakeTwg() }, 'ORB', { now: NOW });
}

describe('buildProjectBlocks: top unblocker fallback', () => {
  test('a blocker without an assignee shows its reporter, labelled as reporter', async () => {
    const blocker = makeIssue({
      key: 'ORB-27',
      summary: 'Legal approval for new payment terms',
      assignee: null,
      reporter: jonas,
      issueLinks: [],
    });
    const result = await boardFor(blocker);
    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0].topUnblocker).toEqual(jonas);
    expect(result.blocks[0].topUnblockerSource).toBe('reporter');
  });

  test('a blocker with an assignee still shows the assignee, labelled as assignee', async () => {
    const blocker = makeIssue({
      key: 'ORB-31',
      summary: 'Payments API returns rate-limit errors under load',
      assignee: priya,
      reporter: sofia,
      issueLinks: [],
    });
    const result = await boardFor(blocker);
    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0].topUnblocker).toEqual(priya);
    expect(result.blocks[0].topUnblockerSource).toBe('assignee');
  });

  test('a blocker with neither assignee nor reporter shows nobody', async () => {
    const blocker = makeIssue({
      key: 'ORB-27',
      summary: 'Legal approval for new payment terms',
      assignee: null,
      reporter: null,
      issueLinks: [],
    });
    const result = await boardFor(blocker);
    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0].topUnblocker).toBeNull();
    expect(result.blocks[0].topUnblockerSource).toBeNull();
  });

  test('the fallback is per row: an owned blocker and an unowned blocker differ', async () => {
    const owned = makeIssue({ key: 'ORB-31', assignee: priya, reporter: sofia, issueLinks: [] });
    const unowned = makeIssue({ key: 'ORB-27', assignee: null, reporter: jonas, issueLinks: [] });
    const waiting = makeIssue({
      key: 'ORB-38',
      issueLinks: [blocksLink('ORB-31'), blocksLink('ORB-27')],
    });
    const jira = new FakeJira([waiting, owned, unowned]);
    const result = await buildProjectBlocks({ jira, twg: new FakeTwg() }, 'ORB', { now: NOW });
    expect(result.blocks).toHaveLength(2);
    const byBlocker = new Map(result.blocks.map((b) => [b.blocker.key, b]));
    expect(byBlocker.get('ORB-31').topUnblocker).toEqual(priya);
    expect(byBlocker.get('ORB-31').topUnblockerSource).toBe('assignee');
    expect(byBlocker.get('ORB-27').topUnblocker).toEqual(jonas);
    expect(byBlocker.get('ORB-27').topUnblockerSource).toBe('reporter');
  });
});
