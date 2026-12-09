// Tests for the get-request-status action (src/index.js).
// The handler reads @forge/kvs, so the test replaces it with a Map-backed
// fake via jest.unstable_mockModule (the same pattern the handler uses in
// production: getTracked over the injected storage). Records are seeded
// through the real trackRequest / markEscalated helpers, so the tests cover
// the full read path, not a hand-built shape.

import { jest } from '@jest/globals';
import { markEscalated, trackRequest } from '../src/lib/tracking.js';

const store = new Map();

jest.unstable_mockModule('@forge/kvs', () => ({
  kvs: {
    async get(key) {
      return store.has(key) ? store.get(key) : undefined;
    },
    async set(key, value) {
      store.set(key, value);
    },
    async delete(key) {
      store.delete(key);
    },
  },
}));

// index.js also imports the Forge clients; stub them so the test never
// touches the real @forge/api.
jest.unstable_mockModule('../src/lib/forge-clients.js', () => ({
  asUserJira: () => ({}),
  asUserTwg: () => ({}),
}));

const { kvs } = await import('@forge/kvs');
const { getRequestStatus } = await import('../src/index.js');

const REQUEST = {
  issueKey: 'ORB-45',
  blockerKey: 'ORB-31',
  unblockerAccountId: 'u-priya',
  unblockerName: 'Priya Nair',
};

describe('get-request-status action', () => {
  beforeEach(() => {
    store.clear();
  });

  test('reports waiting with SLA, requestedAt and the requested issue key', async () => {
    await trackRequest(kvs, { ...REQUEST, requestedAt: '2026-11-14T09:00:00.000Z' });

    const result = await getRequestStatus({ issueKey: 'ORB-45' });

    expect(result).toMatchObject({
      issueKey: 'ORB-45',
      tracked: true,
      status: 'waiting',
      slaHours: 48,
      requestedAt: '2026-11-14T09:00:00.000Z',
      escalatedAt: null,
      blockerKey: 'ORB-31',
      unblockerName: 'Priya Nair',
    });
    expect(result.error).toBeUndefined();
  });

  test('reports escalated with the escalation time once the SLA has fired', async () => {
    await trackRequest(kvs, { ...REQUEST, requestedAt: '2026-11-14T09:00:00.000Z' });
    await markEscalated(kvs, 'ORB-45', '2026-11-16T09:00:00.000Z');

    const result = await getRequestStatus({ issueKey: 'ORB-45' });

    expect(result).toMatchObject({
      issueKey: 'ORB-45',
      tracked: true,
      status: 'escalated',
      slaHours: 48,
      requestedAt: '2026-11-14T09:00:00.000Z',
      escalatedAt: '2026-11-16T09:00:00.000Z',
    });
  });

  test('a request that was never sent is reported honestly, not guessed', async () => {
    const result = await getRequestStatus({ issueKey: 'ORB-99' });

    expect(result).toMatchObject({
      issueKey: 'ORB-99',
      tracked: false,
      status: null,
      slaHours: null,
      requestedAt: null,
      escalatedAt: null,
      blockerKey: null,
      unblockerName: null,
    });
    expect(result.error).toBeUndefined();
    expect(result.notes.join(' ')).toMatch(/no unblock request has been sent/i);
  });

  test('a custom SLA set at send time is reported, not the default', async () => {
    await trackRequest(kvs, {
      ...REQUEST,
      requestedAt: '2026-11-14T09:00:00.000Z',
      slaHours: 24,
    });

    const result = await getRequestStatus({ issueKey: 'ORB-45' });

    expect(result.status).toBe('waiting');
    expect(result.slaHours).toBe(24);
  });

  test('the open issue key from context is used when no issueKey is given', async () => {
    await trackRequest(kvs, { ...REQUEST, requestedAt: '2026-11-14T09:00:00.000Z' });

    const result = await getRequestStatus({ context: { jira: { issueKey: 'ORB-45' } } });

    expect(result.status).toBe('waiting');
    expect(result.issueKey).toBe('ORB-45');
  });

  test('no issue at all returns a clear error instead of a guessed status', async () => {
    const result = await getRequestStatus({});

    expect(result.error).toMatch(/no issue specified/i);
    expect(result.tracked).toBeUndefined();
  });
});
