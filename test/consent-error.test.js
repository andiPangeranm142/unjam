// Tests for the Forge consent-error wiring (src/lib/consent.js).
//
// A Forge asUser call that cannot be authorized throws an error named
// NEEDS_AUTHENTICATION_ERR ("Authentication Required"). Forge only shows
// the "Allow access" consent prompt when a function invocation itself
// fails with that error, so every layer between the product call and
// the resolver must let it through untouched instead of wrapping it in
// a JiraError, a returned { error } object, or a degraded note.
//
// The resolver is tested with the same jest.unstable_mockModule pattern
// as test/request-status.test.js: @forge/resolver and @forge/kvs are
// stubbed, and forge-clients.js is stubbed so asUserJira returns a
// fake Jira client chosen per test.

import { jest } from '@jest/globals';
import { NEEDS_AUTHENTICATION_ERR, throwIfNeedsAuth } from '../src/lib/consent.js';
import { JiraClient, JiraError } from '../src/lib/jira.js';
import { buildProjectBlocks } from '../src/lib/plan.js';
import { loadDemoData } from '../src/lib/demo-data.js';
import { runWatch } from '../src/lib/watch.js';
import { trackRequest } from '../src/lib/tracking.js';
import { FakeJira, blocksLink, makeIssue, makeMapStorage, makePerson } from './helpers.js';

function authError() {
  const err = new Error('Authentication Required');
  err.name = NEEDS_AUTHENTICATION_ERR;
  err.status = 401;
  return err;
}

// --- Mocks for importing src/resolver.js under Jest. ---

const jiraHolder = { current: null };

class FakeResolver {
  constructor() {
    this.handlers = {};
  }

  define(name, fn) {
    this.handlers[name] = fn;
  }

  getDefinitions() {
    return this.handlers;
  }
}

jest.unstable_mockModule('@forge/resolver', () => ({ default: FakeResolver }));

jest.unstable_mockModule('@forge/kvs', () => {
  const store = new Map();
  return {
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
  };
});

jest.unstable_mockModule('../src/lib/forge-clients.js', () => ({
  asUserJira: () => jiraHolder.current,
  asUserTwg: () => ({}),
}));

const { handler } = await import('../src/resolver.js');

// Minimal fake for the seeder: the loader never creates the project
// (Option C), so getProject decides the path. projectExists makes the
// loader take the "exists but empty" branch; without it the loader
// reports projectMissing. failAt names the step that throws failError
// instead of succeeding.
class FakeSeederJira {
  constructor({ projectExists = false, failAt = null, failError = null } = {}) {
    this.projectExists = projectExists;
    this.failAt = failAt;
    this.failError = failError;
    this.createdIssues = [];
    this.createdLinks = [];
  }

  async getProject() {
    if (this.projectExists) return { id: '10000', key: 'ORB', name: 'Orbit Mobile' };
    const err = new Error('No project with the given key exists.');
    err.status = 404;
    throw err;
  }

  async searchProjectOpenIssues() {
    return { issues: [] };
  }

  async getMyPermissions() {
    return { siteAdmin: true, projectAdmin: true };
  }

  async getPriorities() {
    return ['Highest', 'High', 'Medium', 'Low', 'Lowest'];
  }

  async findPerson() {
    if (this.failAt === 'findPerson') throw this.failError;
    return null;
  }

  async createIssue() {
    if (this.failAt === 'createIssue') throw this.failError;
    const key = `ORB-${100 + this.createdIssues.length}`;
    this.createdIssues.push(key);
    return { id: String(100 + this.createdIssues.length), key };
  }

  async transitionIssueToStatus(issueKey, statusName) {
    return { issueKey, status: statusName };
  }

  async createIssueLink({ waitingKey, blockerKey }) {
    this.createdLinks.push({ waitingKey, blockerKey });
    return { id: String(this.createdLinks.length) };
  }
}

describe('throwIfNeedsAuth', () => {
  test('re-throws a Forge consent error unchanged', () => {
    const err = authError();
    let caught = null;
    try {
      throwIfNeedsAuth(err);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(err);
  });

  test('ignores every other error, including null and undefined', () => {
    expect(() => throwIfNeedsAuth(new Error('boom'))).not.toThrow();
    expect(() => throwIfNeedsAuth(null)).not.toThrow();
    expect(() => throwIfNeedsAuth(undefined)).not.toThrow();
  });
});

describe('JiraClient.request', () => {
  test('re-throws a consent error from the fetcher instead of wrapping it', async () => {
    const thrown = authError();
    const client = new JiraClient(async () => {
      throw thrown;
    });
    const err = await client.getIssue('ORB-42').catch((e) => e);
    expect(err).toBe(thrown);
    expect(err.name).toBe(NEEDS_AUTHENTICATION_ERR);
    expect(err).not.toBeInstanceOf(JiraError);
  });

  test('still wraps ordinary fetcher failures in JiraError', async () => {
    const client = new JiraClient(async () => {
      throw new Error('network down');
    });
    await expect(client.getIssue('ORB-42')).rejects.toBeInstanceOf(JiraError);
    await expect(client.getIssue('ORB-42')).rejects.toThrow(/Jira request failed: network down/);
  });

  test('still converts error responses into JiraError with the status', async () => {
    const client = new JiraClient(async () => ({
      status: 404,
      ok: false,
      json: { errorMessages: ['Not found'] },
    }));
    await expect(client.getIssue('ORB-42')).rejects.toMatchObject({ status: 404 });
  });
});

describe('resolver loadDemoData', () => {
  test('returns projectMissing when the ORB project does not exist, instead of an error', async () => {
    jiraHolder.current = new FakeSeederJira();
    const result = await handler.loadDemoData({ payload: {}, context: { accountId: 'u-me' } });
    expect(result.created).toBe(false);
    expect(result.projectMissing).toBe(true);
    expect(result.error).toBeUndefined();
  });

  test('re-throws a consent error from assignee lookup instead of degrading', async () => {
    jiraHolder.current = new FakeSeederJira({ projectExists: true, failAt: 'findPerson', failError: authError() });
    await expect(
      handler.loadDemoData({ payload: {}, context: { accountId: 'u-me' } }),
    ).rejects.toMatchObject({ name: NEEDS_AUTHENTICATION_ERR });
  });

  test('still returns { error } for an ordinary failure', async () => {
    jiraHolder.current = new FakeSeederJira({ projectExists: true, failAt: 'createIssue', failError: new Error('boom') });
    const result = await handler.loadDemoData({ payload: {}, context: { accountId: 'u-me' } });
    expect(result.error).toMatch(/Could not load the demo data: Could not create the demo issue "Release 4.2 to the App Store": boom/);
  });

  test('seeds the demo scenario into an existing empty ORB project', async () => {
    jiraHolder.current = new FakeSeederJira({ projectExists: true });
    const result = await handler.loadDemoData({ payload: {}, context: { accountId: 'u-me' } });
    expect(result.created).toBe(true);
    expect(result.issues).toHaveLength(5);
    expect(result.links).toHaveLength(4);
    expect(result.error).toBeUndefined();
  });
});

describe('intermediate guards on the asUser paths', () => {
  test('buildProjectBlocks re-throws a consent error from a blocker read', async () => {
    const maya = makePerson('u-maya', 'Maya Chen');
    const waiting = makeIssue({
      key: 'ORB-42',
      summary: 'Checkout crashes',
      status: 'To Do',
      assignee: maya,
      reporter: maya,
      issueLinks: [blocksLink('ORB-31')],
    });
    const jira = new FakeJira([waiting]);
    const origGet = jira.getIssue.bind(jira);
    jira.getIssue = async (key) => {
      if (key === 'ORB-31') throw authError();
      return origGet(key);
    };
    await expect(buildProjectBlocks({ jira }, 'ORB')).rejects.toMatchObject({
      name: NEEDS_AUTHENTICATION_ERR,
    });
  });

  test('loadDemoData re-throws a consent error from assignee lookup', async () => {
    const jira = new FakeSeederJira({ projectExists: true, failAt: 'findPerson', failError: authError() });
    await expect(loadDemoData(jira, { fallbackAccountId: 'u-me' })).rejects.toMatchObject({
      name: NEEDS_AUTHENTICATION_ERR,
    });
  });

  test('runWatch re-throws a consent error instead of counting it', async () => {
    const maya = makePerson('u-maya', 'Maya Chen');
    const priya = makePerson('u-priya', 'Priya Nair');
    const waiting = makeIssue({
      key: 'ORB-42',
      summary: 'Checkout crashes',
      assignee: maya,
      reporter: maya,
      issueLinks: [blocksLink('ORB-31')],
    });
    const blocker = makeIssue({ key: 'ORB-31', summary: 'Payments API errors', assignee: priya });
    const jira = new FakeJira([waiting, blocker]);
    jira.getIssue = async () => {
      throw authError();
    };
    const storage = makeMapStorage();
    await trackRequest(storage, {
      issueKey: 'ORB-42',
      blockerKey: 'ORB-31',
      unblockerAccountId: 'u-priya',
      unblockerName: 'Priya Nair',
      requestedAt: '2026-11-11T00:00:00.000Z',
      slaHours: 48,
    });
    await expect(
      runWatch({ jira, storage, now: new Date('2026-11-14T00:00:00.000Z'), triggeredBy: 'manual' }),
    ).rejects.toMatchObject({ name: NEEDS_AUTHENTICATION_ERR });
  });
});
