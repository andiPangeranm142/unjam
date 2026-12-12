import {
  SLA_HOURS,
  clearTracked,
  getTracked,
  getValidatedTracked,
  ghostReason,
  listTracked,
  listValidatedTracked,
  markEscalated,
  trackRequest,
} from '../src/lib/tracking.js';
import { FakeJira, blocksLink, makeIssue, makeMapStorage } from './helpers.js';

const REQUEST = {
  issueKey: 'ORB-45',
  blockerKey: 'ORB-31',
  unblockerAccountId: 'u-priya',
  unblockerName: 'Priya Nair',
};

describe('tracking store', () => {
  test('SLA is 48 hours', () => {
    expect(SLA_HOURS).toBe(48);
  });

  test('trackRequest stores a waiting record and maintains the index', async () => {
    const storage = makeMapStorage();
    const record = await trackRequest(storage, REQUEST);

    expect(record).toMatchObject({
      ...REQUEST,
      slaHours: 48,
      escalatedAt: null,
      status: 'waiting',
    });
    expect(new Date(record.requestedAt).getTime()).not.toBeNaN();
    expect(storage.map.get('track:ORB-45')).toEqual(record);
    expect(storage.map.get('track:index')).toEqual(['ORB-45']);
  });

  test('tracking the same issue twice does not duplicate the index entry', async () => {
    const storage = makeMapStorage();
    await trackRequest(storage, REQUEST);
    await trackRequest(storage, { ...REQUEST, blockerKey: 'ORB-42' });
    expect(storage.map.get('track:index')).toEqual(['ORB-45']);
    expect((await getTracked(storage, 'ORB-45')).blockerKey).toBe('ORB-42');
  });

  test('getTracked returns null for an untracked issue', async () => {
    const storage = makeMapStorage();
    expect(await getTracked(storage, 'ORB-99')).toBeNull();
  });

  test('listTracked returns all records in tracking order', async () => {
    const storage = makeMapStorage();
    await trackRequest(storage, REQUEST);
    await trackRequest(storage, { ...REQUEST, issueKey: 'ORB-38', blockerKey: 'ORB-27' });
    const records = await listTracked(storage);
    expect(records.map((r) => r.issueKey)).toEqual(['ORB-45', 'ORB-38']);
  });

  test('listTracked skips stale index entries without crashing', async () => {
    const storage = makeMapStorage();
    await trackRequest(storage, REQUEST);
    await storage.set('track:index', ['ORB-45', 'ORB-38']); // ORB-38 has no record
    const records = await listTracked(storage);
    expect(records.map((r) => r.issueKey)).toEqual(['ORB-45']);
  });

  test('markEscalated flips status and stamps the time', async () => {
    const storage = makeMapStorage();
    await trackRequest(storage, REQUEST);
    const escalated = await markEscalated(storage, 'ORB-45', '2026-11-14T10:00:00.000Z');
    expect(escalated.status).toBe('escalated');
    expect(escalated.escalatedAt).toBe('2026-11-14T10:00:00.000Z');
    expect((await getTracked(storage, 'ORB-45')).status).toBe('escalated');
  });

  test('markEscalated returns null for an untracked issue', async () => {
    const storage = makeMapStorage();
    expect(await markEscalated(storage, 'ORB-99')).toBeNull();
  });

  test('clearTracked removes the record and its index entry, returns true', async () => {
    const storage = makeMapStorage();
    await trackRequest(storage, REQUEST);
    await trackRequest(storage, { ...REQUEST, issueKey: 'ORB-38', blockerKey: 'ORB-27' });
    expect(await clearTracked(storage, 'ORB-45')).toBe(true);
    expect(await getTracked(storage, 'ORB-45')).toBeNull();
    expect(storage.map.get('track:index')).toEqual(['ORB-38']);
    expect(await listTracked(storage)).toHaveLength(1);
  });

  test('clearTracked returns false for an untracked issue and still cleans the index', async () => {
    const storage = makeMapStorage();
    await storage.set('track:index', ['ORB-45']);
    expect(await clearTracked(storage, 'ORB-45')).toBe(false);
    expect(storage.map.get('track:index')).toEqual([]);
  });
});

describe('tracking identity validation (ghost records)', () => {
  // The live issues a request was sent for: ORB-45 waiting on ORB-31.
  function liveIssues(overrides = {}) {
    const waiting = makeIssue({
      key: 'ORB-45',
      id: '10045',
      created: '2026-11-01T00:00:00.000Z',
      issueLinks: [blocksLink('ORB-31')],
      ...overrides.waiting,
    });
    const blocker = makeIssue({
      key: 'ORB-31',
      id: '10031',
      created: '2026-11-01T00:00:00.000Z',
      ...overrides.blocker,
    });
    return { waiting, blocker, jira: new FakeJira([waiting, blocker]) };
  }

  test('trackRequest stores the waiting and blocker issue IDs as strings', async () => {
    const storage = makeMapStorage();
    const record = await trackRequest(storage, { ...REQUEST, issueId: 10045, blockerId: 10031 });
    expect(record.issueId).toBe('10045');
    expect(record.blockerId).toBe('10031');
    expect(storage.map.get('track:ORB-45')).toEqual(record);
  });

  test('a record whose waiting issue ID no longer matches is a ghost: ignored and deleted', async () => {
    const storage = makeMapStorage();
    // Sent for the old ORB-45 (id 90045); the project was deleted and
    // recreated, so ORB-45 is now a different issue (id 10045).
    await trackRequest(storage, { ...REQUEST, issueId: '90045', blockerId: '10031' });
    const { jira } = liveIssues();
    expect(await getValidatedTracked(storage, 'ORB-45', jira)).toBeNull();
    expect(await getTracked(storage, 'ORB-45')).toBeNull();
    expect(storage.map.get('track:index')).toEqual([]);
  });

  test('a record whose blocker issue ID no longer matches is a ghost: ignored and deleted', async () => {
    const storage = makeMapStorage();
    await trackRequest(storage, { ...REQUEST, issueId: '10045', blockerId: '90031' });
    const { jira } = liveIssues();
    expect(await getValidatedTracked(storage, 'ORB-45', jira)).toBeNull();
    expect(await getTracked(storage, 'ORB-45')).toBeNull();
  });

  test('a legacy record is a ghost when the waiting issue was created after the request', async () => {
    const storage = makeMapStorage();
    await trackRequest(storage, { ...REQUEST, requestedAt: '2026-11-10T00:00:00.000Z' });
    const { jira } = liveIssues({ waiting: { created: '2026-12-01T00:00:00.000Z' } });
    expect(await getValidatedTracked(storage, 'ORB-45', jira)).toBeNull();
    expect(await getTracked(storage, 'ORB-45')).toBeNull();
  });

  test('a legacy record is a ghost when the blocker issue no longer exists', async () => {
    const storage = makeMapStorage();
    await trackRequest(storage, { ...REQUEST, requestedAt: '2026-11-10T00:00:00.000Z' });
    const { waiting } = liveIssues();
    const jira = new FakeJira([waiting]); // ORB-31 is gone
    expect(await getValidatedTracked(storage, 'ORB-45', jira)).toBeNull();
    expect(await getTracked(storage, 'ORB-45')).toBeNull();
  });

  test('a matching record is returned unchanged', async () => {
    const storage = makeMapStorage();
    await trackRequest(storage, { ...REQUEST, issueId: '10045', blockerId: '10031' });
    const { jira } = liveIssues();
    const record = await getValidatedTracked(storage, 'ORB-45', jira);
    expect(record).toMatchObject({ issueKey: 'ORB-45', issueId: '10045', blockerId: '10031' });
    expect(await getTracked(storage, 'ORB-45')).not.toBeNull();
  });

  test('a valid legacy record keeps working and is stamped with the live IDs', async () => {
    const storage = makeMapStorage();
    await trackRequest(storage, { ...REQUEST, requestedAt: '2026-11-10T00:00:00.000Z' });
    const { jira } = liveIssues();
    const record = await getValidatedTracked(storage, 'ORB-45', jira);
    expect(record.issueId).toBe('10045');
    expect(record.blockerId).toBe('10031');
    expect((await getTracked(storage, 'ORB-45')).issueId).toBe('10045');
  });

  test('an unreadable blocker never condemns a record', async () => {
    const storage = makeMapStorage();
    await trackRequest(storage, { ...REQUEST, issueId: '10045', blockerId: '10031' });
    const { jira } = liveIssues();
    jira.failGet.add('ORB-31'); // 403, not 404: identity cannot be checked
    const record = await getValidatedTracked(storage, 'ORB-45', jira);
    expect(record).not.toBeNull();
    expect(await getTracked(storage, 'ORB-45')).not.toBeNull();
  });

  test('listValidatedTracked drops ghosts and keeps valid records', async () => {
    const storage = makeMapStorage();
    await trackRequest(storage, { ...REQUEST, issueId: '90045', blockerId: '10031' });
    await trackRequest(storage, {
      issueKey: 'ORB-38',
      issueId: '10038',
      blockerKey: 'ORB-31',
      blockerId: '10031',
      unblockerAccountId: 'u-priya',
      unblockerName: 'Priya Nair',
    });
    const { waiting, blocker } = liveIssues();
    const other = makeIssue({ key: 'ORB-38', id: '10038', issueLinks: [blocksLink('ORB-31')] });
    const jira = new FakeJira([waiting, blocker, other]);
    const records = await listValidatedTracked(storage, jira);
    expect(records.map((r) => r.issueKey)).toEqual(['ORB-38']);
    expect(await getTracked(storage, 'ORB-45')).toBeNull();
  });

  test('ghostReason needs read evidence before it condemns a record', () => {
    const record = { ...REQUEST, issueId: '90045', blockerId: '90031', requestedAt: '2026-11-10T00:00:00.000Z' };
    expect(ghostReason(record)).toBeNull();
    expect(ghostReason(record, { waitingGone: true })).toMatch(/no longer exists/);
  });
});
