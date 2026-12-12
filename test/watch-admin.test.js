// Daily watch admin tests (ITEM 2).
// The shared watch core (src/lib/watch.js) is exercised directly: it is
// the exact code both the scheduled trigger and the admin page's
// "Run watch now" button call, so these tests cover both paths. The
// resolver methods are thin wrappers over runWatch / listTracked and
// cannot run under Jest (they import @forge/resolver and @forge/kvs).
import { getLastWatchRun, processRecord, runWatch } from '../src/lib/watch.js';
import { saveSettings } from '../src/lib/settings.js';
import { getTracked, trackRequest } from '../src/lib/tracking.js';
import { FakeJira, blocksLink, makeIssue, makeMapStorage, makePerson } from './helpers.js';

const NOW = new Date('2026-11-14T00:00:00.000Z');
const priya = makePerson('u-priya', 'Priya Nair');

function waitingAndBlocker({ blockerStatus = 'In Progress', blockerCategory = 'indeterminate' } = {}) {
  const waiting = makeIssue({
    key: 'ORB-42',
    summary: 'Checkout crashes on iOS 19 when applying promo codes',
    assignee: makePerson('u-maya', 'Maya Chen'),
    reporter: makePerson('u-sofia', 'Sofia Marino'),
    issueLinks: [blocksLink('ORB-31')],
  });
  const blocker = makeIssue({
    key: 'ORB-31',
    summary: 'Payments API returns rate-limit errors under load',
    status: blockerStatus,
    statusCategory: blockerCategory,
    assignee: priya,
  });
  return { waiting, blocker };
}

async function trackedStorage(recordOverrides = {}) {
  const storage = makeMapStorage();
  await trackRequest(storage, {
    issueKey: 'ORB-42',
    blockerKey: 'ORB-31',
    unblockerAccountId: 'u-priya',
    unblockerName: 'Priya Nair',
    requestedAt: '2026-11-11T00:00:00.000Z',
    slaHours: 48,
    ...recordOverrides,
  });
  return storage;
}

describe('runWatch: the shared watch code', () => {
  test('an overdue record is escalated once: comment on the blocker, then marked escalated', async () => {
    const { waiting, blocker } = waitingAndBlocker();
    const jira = new FakeJira([waiting, blocker]);
    const storage = await trackedStorage();
    // Requested 2026-11-11, SLA 48h: the deadline passed on 2026-11-13.
    const summary = await runWatch({ jira, storage, now: NOW, triggeredBy: 'manual' });

    expect(summary).toEqual({ checked: 1, cleared: 0, escalated: 1, errors: 0 });
    expect(jira.comments).toHaveLength(1);
    expect(jira.comments[0].issueKey).toBe('ORB-31');
    const record = await getTracked(storage, 'ORB-42');
    expect(record.escalatedAt).toBe('2026-11-14T00:00:00.000Z');
    expect(record.status).toBe('escalated');
    const lastRun = await getLastWatchRun(storage);
    expect(lastRun).toMatchObject({ checked: 1, escalated: 1, triggeredBy: 'manual' });
    expect(lastRun.at).toBe('2026-11-14T00:00:00.000Z');
  });

  test('a second run does not escalate the same record again', async () => {
    const { waiting, blocker } = waitingAndBlocker();
    const jira = new FakeJira([waiting, blocker]);
    const storage = await trackedStorage();
    await runWatch({ jira, storage, now: NOW, triggeredBy: 'manual' });
    const second = await runWatch({ jira, storage, now: NOW, triggeredBy: 'manual' });

    expect(second).toEqual({ checked: 1, cleared: 0, escalated: 0, errors: 0 });
    expect(jira.comments).toHaveLength(1);
  });

  test('a record within its SLA is skipped with no comment', async () => {
    const { waiting, blocker } = waitingAndBlocker();
    const jira = new FakeJira([waiting, blocker]);
    const storage = await trackedStorage({ requestedAt: '2026-11-13T12:00:00.000Z' });
    const summary = await runWatch({ jira, storage, now: NOW, triggeredBy: 'manual' });

    expect(summary).toEqual({ checked: 1, cleared: 0, escalated: 0, errors: 0 });
    expect(jira.comments).toEqual([]);
    expect((await getTracked(storage, 'ORB-42')).escalatedAt).toBeNull();
  });

  test('a done blocker clears the record with a comment on the waiting issue', async () => {
    const { waiting, blocker } = waitingAndBlocker({ blockerStatus: 'Done', blockerCategory: 'done' });
    const jira = new FakeJira([waiting, blocker]);
    const storage = await trackedStorage();
    const summary = await runWatch({ jira, storage, now: NOW, triggeredBy: 'manual' });

    expect(summary).toEqual({ checked: 1, cleared: 1, escalated: 0, errors: 0 });
    expect(jira.comments).toHaveLength(1);
    expect(jira.comments[0].issueKey).toBe('ORB-42');
    expect(await getTracked(storage, 'ORB-42')).toBeNull();
  });

  test('no tracked requests returns a zero-checked summary and records the run', async () => {
    const jira = new FakeJira([]);
    const storage = makeMapStorage();
    const summary = await runWatch({ jira, storage, now: NOW, triggeredBy: 'schedule' });

    expect(summary).toEqual({ checked: 0 });
    expect(jira.comments).toEqual([]);
    const lastRun = await getLastWatchRun(storage);
    expect(lastRun).toMatchObject({ checked: 0, triggeredBy: 'schedule' });
  });

  test('follow-up disabled: an overdue record is never escalated', async () => {
    const { waiting, blocker } = waitingAndBlocker();
    const jira = new FakeJira([waiting, blocker]);
    const storage = await trackedStorage();
    await saveSettings(storage, { slaHours: 48, followUpEnabled: false, criticalThreshold: 75 });
    const summary = await runWatch({ jira, storage, now: NOW, triggeredBy: 'manual' });

    expect(summary).toEqual({ checked: 1, cleared: 0, escalated: 0, errors: 0 });
    expect(jira.comments).toEqual([]);
  });
});

describe('processRecord: anti-double-escalation guard', () => {
  test('an already-escalated record is skipped even when past SLA', async () => {
    const { waiting, blocker } = waitingAndBlocker();
    const jira = new FakeJira([waiting, blocker]);
    const storage = await trackedStorage();
    const record = await getTracked(storage, 'ORB-42');
    record.escalatedAt = '2026-11-13T10:00:00.000Z';
    await storage.set('track:ORB-42', record);

    const outcome = await processRecord(jira, record, NOW, { storage, followUpEnabled: true });
    expect(outcome).toBe('skipped');
    expect(jira.comments).toEqual([]);
  });

  test('a failed escalation comment leaves the record unmarked, so the next run retries', async () => {
    const { waiting, blocker } = waitingAndBlocker();
    const jira = new FakeJira([waiting, blocker]);
    jira.postComment = async () => {
      throw new Error('comment failed');
    };
    const storage = await trackedStorage();
    const record = await getTracked(storage, 'ORB-42');

    await expect(processRecord(jira, record, NOW, { storage })).rejects.toThrow('comment failed');
    expect((await getTracked(storage, 'ORB-42')).escalatedAt).toBeNull();
  });
});

describe('runWatch: ghost records', () => {
  test('an ID-mismatched ghost is deleted silently: no escalation, no cleared comment', async () => {
    const { waiting, blocker } = waitingAndBlocker();
    const jira = new FakeJira([waiting, blocker]);
    // Sent for a previous ORB-42 (different numeric ID) before the
    // project was deleted and recreated. Long past SLA, so a watch that
    // trusted the key alone would escalate on the new issue.
    const storage = await trackedStorage({ issueId: '90042', blockerId: blocker.id });
    const summary = await runWatch({ jira, storage, now: NOW, triggeredBy: 'manual' });

    expect(summary).toEqual({ checked: 1, cleared: 1, escalated: 0, errors: 0 });
    expect(jira.comments).toEqual([]);
    expect(await getTracked(storage, 'ORB-42')).toBeNull();
  });

  test('a legacy record whose blocker no longer exists is deleted silently', async () => {
    const { waiting } = waitingAndBlocker();
    const jira = new FakeJira([waiting]); // ORB-31 is gone
    const storage = await trackedStorage();
    const summary = await runWatch({ jira, storage, now: NOW, triggeredBy: 'manual' });

    expect(summary).toEqual({ checked: 1, cleared: 1, escalated: 0, errors: 0 });
    expect(jira.comments).toEqual([]);
    expect(await getTracked(storage, 'ORB-42')).toBeNull();
  });

  test('a legacy record for an issue created after the request is deleted silently', async () => {
    const { waiting, blocker } = waitingAndBlocker();
    waiting.created = '2026-11-13T00:00:00.000Z'; // after requestedAt 2026-11-11
    const jira = new FakeJira([waiting, blocker]);
    const storage = await trackedStorage();
    const summary = await runWatch({ jira, storage, now: NOW, triggeredBy: 'manual' });

    expect(summary).toEqual({ checked: 1, cleared: 1, escalated: 0, errors: 0 });
    expect(jira.comments).toEqual([]);
    expect(await getTracked(storage, 'ORB-42')).toBeNull();
  });

  test('a matching ID record still escalates normally', async () => {
    const { waiting, blocker } = waitingAndBlocker();
    const jira = new FakeJira([waiting, blocker]);
    const storage = await trackedStorage({ issueId: waiting.id, blockerId: blocker.id });
    const summary = await runWatch({ jira, storage, now: NOW, triggeredBy: 'manual' });

    expect(summary).toEqual({ checked: 1, cleared: 0, escalated: 1, errors: 0 });
    expect(jira.comments).toHaveLength(1);
    expect(jira.comments[0].issueKey).toBe('ORB-31');
    expect((await getTracked(storage, 'ORB-42')).status).toBe('escalated');
  });

  test('a matching ID record still clears with a comment when the blocker is done', async () => {
    const { waiting, blocker } = waitingAndBlocker({
      blockerStatus: 'Done',
      blockerCategory: 'done',
    });
    const jira = new FakeJira([waiting, blocker]);
    const storage = await trackedStorage({ issueId: waiting.id, blockerId: blocker.id });
    const summary = await runWatch({ jira, storage, now: NOW, triggeredBy: 'manual' });

    expect(summary).toEqual({ checked: 1, cleared: 1, escalated: 0, errors: 0 });
    expect(jira.comments).toHaveLength(1);
    expect(jira.comments[0].issueKey).toBe('ORB-42');
    expect(await getTracked(storage, 'ORB-42')).toBeNull();
  });
});
