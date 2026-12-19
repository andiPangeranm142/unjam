import {
  listOutcomes,
  MAX_OUTCOMES,
  outcomeFromRecord,
  recordOutcome,
  responsivenessByAccount,
  summarizeOutcomes,
} from '../src/lib/outcomes.js';
import { processRecord } from '../src/lib/watch.js';

function fakeStorage() {
  const data = new Map();
  return {
    data,
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value) {
      data.set(key, value);
    },
    async delete(key) {
      data.delete(key);
    },
  };
}

const RECORD = {
  issueKey: 'ORB-2',
  issueId: '102',
  blockerKey: 'ORB-3',
  blockerId: '103',
  unblockerAccountId: 'acc-priya',
  unblockerName: 'Priya',
  requestedAt: '2026-12-10T00:00:00.000Z',
  slaHours: 48,
  escalatedAt: null,
  status: 'waiting',
};

describe('outcomeFromRecord', () => {
  test('measures hours to clear and SLA outcome', () => {
    const entry = outcomeFromRecord(RECORD, {
      clearedAt: new Date('2026-12-11T06:00:00.000Z'),
      reason: 'blocker-done',
    });
    expect(entry.hoursToClear).toBe(30);
    expect(entry.withinSla).toBe(true);
    expect(entry.escalatedBeforeClear).toBe(false);
    expect(entry.unblockerName).toBeUndefined();
  });

  test('a clear after escalation and past the SLA says so', () => {
    const entry = outcomeFromRecord(
      { ...RECORD, escalatedAt: '2026-12-12T01:00:00.000Z' },
      { clearedAt: new Date('2026-12-13T00:00:00.000Z'), reason: 'link-removed' },
    );
    expect(entry.hoursToClear).toBe(72);
    expect(entry.withinSla).toBe(false);
    expect(entry.escalatedBeforeClear).toBe(true);
  });

  test('an unparsable request time records nothing', () => {
    expect(
      outcomeFromRecord({ ...RECORD, requestedAt: 'not-a-date' }, { reason: 'blocker-done' }),
    ).toBeNull();
  });
});

describe('recordOutcome and summarizeOutcomes', () => {
  test('ledger appends, caps, and summarizes honestly', async () => {
    const storage = fakeStorage();
    await recordOutcome(storage, RECORD, {
      clearedAt: new Date('2026-12-11T00:00:00.000Z'),
      reason: 'blocker-done',
    });
    await recordOutcome(
      storage,
      { ...RECORD, issueKey: 'ORB-4', escalatedAt: '2026-12-12T00:00:00.000Z' },
      { clearedAt: new Date('2026-12-14T00:00:00.000Z'), reason: 'blocker-done' },
    );
    const outcomes = await listOutcomes(storage);
    expect(outcomes).toHaveLength(2);
    const summary = summarizeOutcomes(outcomes);
    expect(summary.clearedCount).toBe(2);
    expect(summary.medianHoursToClear).toBe(60);
    expect(summary.withinSlaCount).toBe(1);
    expect(summary.withinSlaRate).toBe(50);
    expect(summary.escalatedBeforeClearCount).toBe(1);
  });

  test('empty ledger summarizes to zeros and nulls, never invented numbers', () => {
    expect(summarizeOutcomes([])).toEqual({
      clearedCount: 0,
      medianHoursToClear: null,
      withinSlaCount: 0,
      withinSlaRate: null,
      escalatedBeforeClearCount: 0,
    });
  });

  test('ledger keeps only the most recent outcomes', async () => {
    const storage = fakeStorage();
    for (let i = 0; i < MAX_OUTCOMES + 5; i += 1) {
      await recordOutcome(
        storage,
        { ...RECORD, issueKey: `ORB-${i}` },
        { clearedAt: new Date('2026-12-11T00:00:00.000Z'), reason: 'blocker-done' },
      );
    }
    const outcomes = await listOutcomes(storage);
    expect(outcomes).toHaveLength(MAX_OUTCOMES);
    expect(outcomes[0].issueKey).toBe('ORB-5');
  });

  test('a storage failure never throws into the watch run', async () => {
    const broken = {
      async get() {
        throw new Error('kvs down');
      },
      async set() {
        throw new Error('kvs down');
      },
      async delete() {},
    };
    await expect(
      recordOutcome(broken, RECORD, { reason: 'blocker-done' }),
    ).resolves.toBeNull();
    await expect(listOutcomes(broken)).resolves.toEqual([]);
  });
});

describe('responsivenessByAccount', () => {
  test('counts clears and median hours per person', () => {
    const map = responsivenessByAccount([
      { unblockerAccountId: 'a', hoursToClear: 10 },
      { unblockerAccountId: 'a', hoursToClear: 30 },
      { unblockerAccountId: 'a', hoursToClear: 20 },
      { unblockerAccountId: 'b', hoursToClear: 5 },
      { unblockerAccountId: null, hoursToClear: 5 },
    ]);
    expect(map.get('a')).toEqual({ clears: 3, medianHours: 20 });
    expect(map.get('b')).toEqual({ clears: 1, medianHours: 5 });
    expect(map.size).toBe(2);
  });
});

describe('watch records outcomes only for real clears', () => {
  function fakeJira(issues) {
    return {
      comments: [],
      async getIssue(key) {
        const issue = issues[key];
        if (!issue) {
          const err = new Error('not found');
          err.status = 404;
          throw err;
        }
        return issue;
      },
      async postComment(key, adf) {
        this.comments.push({ key, adf });
        return { id: '1' };
      },
    };
  }

  const waiting = {
    key: 'ORB-2',
    id: '102',
    statusCategory: 'indeterminate',
    issueLinks: [{ type: 'Blocks', direction: 'inward', linkedKey: 'ORB-3' }],
  };

  test('blocker done records one outcome and clears tracking', async () => {
    const storage = fakeStorage();
    await storage.set('track:ORB-2', RECORD);
    await storage.set('track:index', ['ORB-2']);
    const jira = fakeJira({
      'ORB-2': waiting,
      'ORB-3': { key: 'ORB-3', id: '103', statusCategory: 'done', issueLinks: [] },
    });
    const result = await processRecord(jira, RECORD, new Date('2026-12-11T12:00:00.000Z'), {
      storage,
    });
    expect(result).toBe('cleared');
    const outcomes = await listOutcomes(storage);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ reason: 'blocker-done', hoursToClear: 36 });
    expect(await storage.get('track:ORB-2')).toBeNull();
  });

  test('a deleted blocker is not recorded as an unblock success', async () => {
    const storage = fakeStorage();
    await storage.set('track:ORB-2', RECORD);
    await storage.set('track:index', ['ORB-2']);
    const jira = fakeJira({ 'ORB-2': waiting });
    const result = await processRecord(jira, RECORD, new Date('2026-12-11T12:00:00.000Z'), {
      storage,
    });
    expect(result).toBe('cleared');
    expect(await listOutcomes(storage)).toEqual([]);
  });

  test('a finished waiting issue is not recorded either', async () => {
    const storage = fakeStorage();
    await storage.set('track:ORB-2', RECORD);
    await storage.set('track:index', ['ORB-2']);
    const jira = fakeJira({
      'ORB-2': { ...waiting, statusCategory: 'done' },
      'ORB-3': { key: 'ORB-3', id: '103', statusCategory: 'indeterminate', issueLinks: [] },
    });
    await processRecord(jira, RECORD, new Date('2026-12-11T12:00:00.000Z'), { storage });
    expect(await listOutcomes(storage)).toEqual([]);
  });
});
