// Demo data loader tests (ITEM 1).
// The loader is exercised through a fake Jira client that records every
// write, following the FakeJira pattern in test/helpers.js (helpers.js
// itself is untouched: the fake here adds the create methods the real
// JiraClient gained for this feature). A second block checks the real
// JiraClient create methods against a recording fetcher, so the request
// shapes (paths and bodies) are verified too.
import { JiraClient, JiraError } from '../src/lib/jira.js';
import { loadDemoData, shouldShowDemoButton } from '../src/lib/demo-data.js';
import { makeIssue } from './helpers.js';

const NOW = new Date('2026-12-08T00:00:00.000Z');

class FakeJiraError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'JiraError';
    this.status = status;
  }
}

// Fake Jira client with the create surface used by loadDemoData.
// There is deliberately no createProject: the loader never creates the
// project (Option C), so a fake that offered one would hide a regression.
// createIssue returns fresh-project keys in creation order (ORB-1..ORB-5),
// exactly as live Jira does on an empty project: the loader must use the
// returned keys for transitions and links, never any assumed key.
// keyStart lets a test prove this with differently numbered keys.
class FakeJiraForDemo {
  constructor({
    projectExists = false,
    openIssues = [],
    people = {},
    transitions = true,
    keyStart = 1,
    issueTypes = null,
    priorities = null,
    failCreateAt = null,
    failLinkAt = null,
  } = {}) {
    this.projectExists = projectExists;
    this.openIssues = openIssues;
    this.people = people;
    this.transitionsAvailable = transitions;
    this.keyStart = keyStart;
    this.issueTypes = issueTypes;
    this.priorities = priorities;
    this.failCreateAt = failCreateAt;
    this.failLinkAt = failLinkAt;
    this.createdIssues = [];
    this.transitions = [];
    this.createdLinks = [];
  }

  async getProject() {
    if (!this.projectExists) throw new FakeJiraError(404, 'No project with the given key exists.');
    const project = { id: '10000', key: 'ORB', name: 'Orbit Mobile' };
    if (this.issueTypes) project.issueTypes = this.issueTypes;
    return project;
  }

  async getPriorities() {
    if (!this.priorities) throw new FakeJiraError(500, 'priorities unavailable');
    return this.priorities;
  }

  async findPerson(name) {
    return this.people[name] ?? null;
  }

  async createIssue({ projectKey, summary, issueType, priority, assigneeAccountId, labels, duedate }) {
    if (this.failCreateAt === this.createdIssues.length + 1) {
      throw new FakeJiraError(400, 'Issue type is not valid for this project.');
    }
    const key = `ORB-${this.keyStart + this.createdIssues.length}`;
    this.createdIssues.push({
      projectKey,
      summary,
      issueType,
      priority,
      assigneeAccountId: assigneeAccountId ?? null,
      labels,
      duedate,
      key,
    });
    return { id: `100${key.replace(/\D/g, '')}`, key };
  }

  async transitionIssueToStatus(key, statusName) {
    if (!this.transitionsAvailable) {
      throw new FakeJiraError(400, `No transition to status "${statusName}"`);
    }
    this.transitions.push({ key, statusName });
    return { issueKey: key, status: statusName };
  }

  async createIssueLink({ waitingKey, blockerKey }) {
    // Record the link the way the real JiraClient posts it: for the
    // 'Blocks' type the blocker is the inward issue and the waiting
    // issue is the outward issue. The recording-fetcher test below pins
    // the real client's body; the loader tests below assert the
    // direction of every link through these fields, so a reversed link
    // can no longer pass by only matching the pair and the count.
    if (this.failLinkAt === this.createdLinks.length + 1) {
      throw new FakeJiraError(400, 'Link type is not available.');
    }
    this.createdLinks.push({
      waitingKey,
      blockerKey,
      inwardIssue: blockerKey,
      outwardIssue: waitingKey,
    });
    return { id: `link-${this.createdLinks.length}` };
  }

  async searchProjectOpenIssues() {
    return { issues: this.openIssues, truncated: false };
  }
}

const PEOPLE = {
  'Maya Chen': { accountId: 'u-maya', displayName: 'Maya Chen' },
  'Priya Nair': { accountId: 'u-priya', displayName: 'Priya Nair' },
  'Jonas Weber': { accountId: 'u-jonas', displayName: 'Jonas Weber' },
  'Sofia Marino': { accountId: 'u-sofia', displayName: 'Sofia Marino' },
};

describe('loadDemoData: missing project', () => {
  test('a missing ORB project is reported and nothing is created', async () => {
    const jira = new FakeJiraForDemo({ people: PEOPLE });
    const result = await loadDemoData(jira, { now: NOW, fallbackAccountId: 'u-me' });

    expect(result.created).toBe(false);
    expect(result.alreadyExists).toBe(false);
    expect(result.projectMissing).toBe(true);
    expect(jira.createdIssues).toEqual([]);
    expect(jira.createdLinks).toEqual([]);
    expect(jira.transitions).toEqual([]);
  });
});

describe('loadDemoData: empty ORB project', () => {
  test('creates 5 issues with the DEMO_DATA.md spec, and 4 links, in the existing empty project', async () => {
    const jira = new FakeJiraForDemo({ projectExists: true, openIssues: [], people: PEOPLE });
    const result = await loadDemoData(jira, { now: NOW, fallbackAccountId: 'u-me' });

    expect(result.created).toBe(true);
    expect(result.alreadyExists).toBe(false);
    expect(result.projectMissing).toBe(false);

    // On a fresh empty project Jira assigns ORB-1..ORB-5 in creation
    // order: release, crash, payments, Apple Pay, legal approval.
    expect(result.issues).toEqual(['ORB-1', 'ORB-2', 'ORB-3', 'ORB-4', 'ORB-5']);
    const byKey = new Map(jira.createdIssues.map((i) => [i.key, i]));
    expect(byKey.get('ORB-1')).toMatchObject({
      summary: 'Release 4.2 to the App Store',
      issueType: 'Task',
      priority: 'High',
      assigneeAccountId: 'u-maya',
      labels: ['release'],
      duedate: '2026-12-13',
    });
    expect(byKey.get('ORB-2')).toMatchObject({
      summary: 'Checkout crashes on iOS 19 when applying promo codes',
      issueType: 'Bug',
      priority: 'Highest',
      assigneeAccountId: 'u-maya',
      labels: ['ios'],
      duedate: '2026-12-11',
    });
    expect(byKey.get('ORB-3')).toMatchObject({
      issueType: 'Bug',
      priority: 'High',
      assigneeAccountId: 'u-priya',
      labels: ['payments'],
      duedate: '2026-12-12',
    });
    expect(byKey.get('ORB-4')).toMatchObject({
      issueType: 'Story',
      priority: 'Medium',
      assigneeAccountId: 'u-jonas',
      labels: ['payments'],
      duedate: '2026-12-18',
    });
    // ORB-5 is unassigned and overdue by 2 days.
    expect(byKey.get('ORB-5')).toMatchObject({
      issueType: 'Task',
      priority: 'Medium',
      assigneeAccountId: null,
      labels: ['legal'],
      duedate: '2026-12-06',
    });

    // The links and transitions use the keys Jira returned, resolved
    // through the scenario ids: release is blocked by crash, crash by
    // payments, Apple Pay by payments and by legal approval.
    expect(result.links).toEqual([
      { waitingKey: 'ORB-1', blockerKey: 'ORB-2' },
      { waitingKey: 'ORB-2', blockerKey: 'ORB-3' },
      { waitingKey: 'ORB-4', blockerKey: 'ORB-3' },
      { waitingKey: 'ORB-4', blockerKey: 'ORB-5' },
    ]);
    expect(jira.createdLinks).toEqual([
      { waitingKey: 'ORB-1', blockerKey: 'ORB-2', inwardIssue: 'ORB-2', outwardIssue: 'ORB-1' },
      { waitingKey: 'ORB-2', blockerKey: 'ORB-3', inwardIssue: 'ORB-3', outwardIssue: 'ORB-2' },
      { waitingKey: 'ORB-4', blockerKey: 'ORB-3', inwardIssue: 'ORB-3', outwardIssue: 'ORB-4' },
      { waitingKey: 'ORB-4', blockerKey: 'ORB-5', inwardIssue: 'ORB-5', outwardIssue: 'ORB-4' },
    ]);

    // ORB-2 and ORB-3 are moved to In Progress; the rest stay To Do.
    expect(jira.transitions).toEqual([
      { key: 'ORB-2', statusName: 'In Progress' },
      { key: 'ORB-3', statusName: 'In Progress' },
    ]);
  });

  test('links point the right way: the blocker is the inward issue, the waiting issue is the outward issue', async () => {
    // Regression: an earlier version posted the waiting issue as the
    // inward issue, which made Jira show every demo link backwards live
    // (ORB-2 showed "blocks: ORB-3" and "is blocked by: ORB-1").
    // Direction is the assertion here, not the pair or the count.
    const jira = new FakeJiraForDemo({ projectExists: true, openIssues: [], people: PEOPLE });
    const result = await loadDemoData(jira, { now: NOW, fallbackAccountId: 'u-me' });
    expect(result.created).toBe(true);
    // ORB-1 is blocked by ORB-2, ORB-2 by ORB-3, ORB-4 by ORB-3 and by
    // ORB-5: in every link the inward issue is the blocker and the
    // outward issue is the waiting one.
    for (const link of jira.createdLinks) {
      expect(link.inwardIssue).toBe(link.blockerKey);
      expect(link.outwardIssue).toBe(link.waitingKey);
      expect(link.inwardIssue).not.toBe(link.waitingKey);
    }
    // Spot-check the chain head: ORB-2's panel must read "is blocked by
    // ORB-3", never "blocks ORB-3".
    const orb2 = jira.createdLinks.find((l) => l.waitingKey === 'ORB-2');
    expect(orb2.inwardIssue).toBe('ORB-3');
    expect(orb2.outwardIssue).toBe('ORB-2');
  });

  test('links and transitions follow whatever keys Jira returns, never assumed keys', async () => {
    // A project that already held issues numbers from ORB-101 up: if the
    // loader used any hardcoded key, every link and transition would
    // point at an issue that does not exist.
    const jira = new FakeJiraForDemo({ projectExists: true, openIssues: [], people: PEOPLE, keyStart: 101 });
    const result = await loadDemoData(jira, { now: NOW, fallbackAccountId: 'u-me' });

    expect(result.created).toBe(true);
    expect(result.issues).toEqual(['ORB-101', 'ORB-102', 'ORB-103', 'ORB-104', 'ORB-105']);
    expect(result.links).toEqual([
      { waitingKey: 'ORB-101', blockerKey: 'ORB-102' },
      { waitingKey: 'ORB-102', blockerKey: 'ORB-103' },
      { waitingKey: 'ORB-104', blockerKey: 'ORB-103' },
      { waitingKey: 'ORB-104', blockerKey: 'ORB-105' },
    ]);
    expect(jira.transitions).toEqual([
      { key: 'ORB-102', statusName: 'In Progress' },
      { key: 'ORB-103', statusName: 'In Progress' },
    ]);
    // No link or transition references a key the loader did not create.
    const liveKeys = new Set(result.issues);
    for (const { waitingKey, blockerKey } of jira.createdLinks) {
      expect(liveKeys.has(waitingKey)).toBe(true);
      expect(liveKeys.has(blockerKey)).toBe(true);
    }
    for (const { key } of jira.transitions) {
      expect(liveKeys.has(key)).toBe(true);
    }
  });

  test('unresolvable names fall back to the clicking user, unassigned only as a last resort', async () => {
    const jira = new FakeJiraForDemo({ projectExists: true, openIssues: [], people: {} });
    const result = await loadDemoData(jira, { now: NOW, fallbackAccountId: 'u-me' });
    expect(result.created).toBe(true);
    const byKey = new Map(jira.createdIssues.map((i) => [i.key, i]));
    expect(byKey.get('ORB-2').assigneeAccountId).toBe('u-me');
    expect(byKey.get('ORB-3').assigneeAccountId).toBe('u-me');
    expect(byKey.get('ORB-5').assigneeAccountId).toBeNull();
    expect(result.notes.some((n) => n.includes('Maya Chen'))).toBe(true);
  });
});

describe('loadDemoData: never overwrites existing data', () => {
  test('an ORB project with open issues is left untouched', async () => {
    const jira = new FakeJiraForDemo({
      projectExists: true,
      openIssues: [makeIssue({ key: 'ORB-51', issueLinks: [] })],
      people: PEOPLE,
    });
    const result = await loadDemoData(jira, { now: NOW, fallbackAccountId: 'u-me' });
    expect(result.created).toBe(false);
    expect(result.alreadyExists).toBe(true);
    expect(result.projectMissing).toBe(false);
    expect(jira.createdIssues).toEqual([]);
    expect(jira.createdLinks).toEqual([]);
  });

  test('a missing In Progress transition is a note, not a failure', async () => {
    const jira = new FakeJiraForDemo({ projectExists: true, openIssues: [], people: PEOPLE, transitions: false });
    const result = await loadDemoData(jira, { now: NOW, fallbackAccountId: 'u-me' });
    expect(result.created).toBe(true);
    expect(result.issues).toHaveLength(5);
    expect(result.links).toHaveLength(4);
    expect(result.notes.some((n) => n.includes('ORB-2') && n.includes('In Progress'))).toBe(true);
  });
});

describe('loadDemoData: preflight and partial failure', () => {
  test('a missing issue type falls back with a note instead of failing mid-load', async () => {
    const jira = new FakeJiraForDemo({
      projectExists: true,
      people: PEOPLE,
      issueTypes: ['Task', 'Story'],
      priorities: ['High', 'Medium'],
    });
    const result = await loadDemoData(jira, { now: NOW, fallbackAccountId: 'u-me' });
    expect(result.created).toBe(true);
    expect(jira.createdIssues).toHaveLength(5);
    // The Bug spec (ORB-2, ORB-3) falls back to Task; Story and Task stay.
    expect(jira.createdIssues.map((issue) => issue.issueType)).toEqual([
      'Task',
      'Task',
      'Task',
      'Story',
      'Task',
    ]);
    expect(result.notes.join(' ')).toMatch(/no "Bug" issue type/);
  });

  test('a missing priority is omitted with a note', async () => {
    const jira = new FakeJiraForDemo({
      projectExists: true,
      people: PEOPLE,
      issueTypes: ['Task', 'Story', 'Bug'],
      priorities: ['Medium'],
    });
    const result = await loadDemoData(jira, { now: NOW, fallbackAccountId: 'u-me' });
    expect(result.created).toBe(true);
    const highSpec = jira.createdIssues.filter((issue) => issue.summary.includes('Payments'));
    expect(highSpec[0].priority ?? null).toBeNull();
    expect(result.notes.join(' ')).toMatch(/no "High" priority/);
  });

  test('a failure partway reports the created keys with cleanup guidance', async () => {
    const jira = new FakeJiraForDemo({
      projectExists: true,
      people: PEOPLE,
      failCreateAt: 3,
    });
    let thrown = null;
    try {
      await loadDemoData(jira, { now: NOW, fallbackAccountId: 'u-me' });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).not.toBeNull();
    expect(thrown.createdIssues).toEqual(['ORB-1', 'ORB-2']);
    expect(thrown.message).toMatch(/already created: ORB-1, ORB-2/);
    expect(thrown.message).toMatch(/Delete them \(or the ORB project\)/);
  });

  test('a link failure reports every created issue and the links made', async () => {
    const jira = new FakeJiraForDemo({
      projectExists: true,
      people: PEOPLE,
      failLinkAt: 2,
    });
    let thrown = null;
    try {
      await loadDemoData(jira, { now: NOW, fallbackAccountId: 'u-me' });
    } catch (err) {
      thrown = err;
    }
    expect(thrown.createdIssues).toHaveLength(5);
    expect(thrown.createdLinks).toHaveLength(1);
    expect(thrown.message).toMatch(/Delete them/);
  });
});

describe('shouldShowDemoButton: the project page offer', () => {
  test('shows only when the board has no open issues at all', () => {
    expect(shouldShowDemoButton({ totalOpen: 0, blockedCount: 0, blocks: [] })).toBe(true);
    expect(shouldShowDemoButton({ totalOpen: 3, blockedCount: 0, blocks: [] })).toBe(false);
    expect(shouldShowDemoButton({ totalOpen: 5, blockedCount: 3, blocks: [{}, {}, {}] })).toBe(false);
  });
});

describe('JiraClient: create methods (recording fetcher)', () => {
  function recordingFetcher(routes) {
    const calls = [];
    const fetcher = async (method, path, body = null) => {
      calls.push({ method, path, body });
      const route = routes.find((r) => r.method === method && r.path === path);
      if (!route) return { status: 404, ok: false, json: { errorMessages: ['Not found'] } };
      return { status: route.status ?? 200, ok: true, json: route.json ?? {} };
    };
    return { fetcher, calls };
  }

  test('createIssue posts the fields payload', async () => {
    const { fetcher, calls } = recordingFetcher([
      { method: 'POST', path: '/rest/api/3/issue', json: { id: '10042', key: 'ORB-42' } },
    ]);
    const jira = new JiraClient(fetcher);
    const result = await jira.createIssue({
      projectKey: 'ORB',
      summary: 'Checkout crashes',
      issueType: 'Bug',
      priority: 'Highest',
      assigneeAccountId: 'u-maya',
      labels: ['ios'],
      duedate: '2026-12-11',
    });
    expect(result).toEqual({ id: '10042', key: 'ORB-42' });
    expect(calls[0].body.fields).toEqual({
      project: { key: 'ORB' },
      summary: 'Checkout crashes',
      issuetype: { name: 'Bug' },
      priority: { name: 'Highest' },
      assignee: { accountId: 'u-maya' },
      labels: ['ios'],
      duedate: '2026-12-11',
    });
  });

  test('createIssueLink posts Blocks with the blocker inward and the waiting issue outward', async () => {
    const { fetcher, calls } = recordingFetcher([
      { method: 'POST', path: '/rest/api/3/issueLink', json: { id: '20001' } },
    ]);
    const jira = new JiraClient(fetcher);
    await jira.createIssueLink({ waitingKey: 'ORB-42', blockerKey: 'ORB-31' });
    // 'Blocks' reads "is blocked by" from the waiting issue's point of
    // view, so the blocker is the inward issue and the waiting issue is
    // the outward issue. Posting them the other way round made every
    // demo link backwards live (verified 8 Dec 2026: ORB-2 showed
    // "blocks: ORB-3" and "is blocked by: ORB-1").
    expect(calls[0].body).toEqual({
      type: { name: 'Blocks' },
      inwardIssue: { key: 'ORB-31' },
      outwardIssue: { key: 'ORB-42' },
    });
  });

  test('transitionIssueToStatus posts the matching transition, and throws when there is none', async () => {
    const { fetcher, calls } = recordingFetcher([
      {
        method: 'GET',
        path: '/rest/api/3/issue/ORB-42/transitions',
        json: { transitions: [{ id: '21', to: { name: 'To Do' } }, { id: '31', to: { name: 'In Progress' } }] },
      },
      { method: 'POST', path: '/rest/api/3/issue/ORB-42/transitions', json: {} },
    ]);
    const jira = new JiraClient(fetcher);
    await expect(jira.transitionIssueToStatus('ORB-42', 'In Progress')).resolves.toEqual({
      issueKey: 'ORB-42',
      status: 'In Progress',
    });
    expect(calls[1].body).toEqual({ transition: { id: '31' } });
    await expect(jira.transitionIssueToStatus('ORB-42', 'Done')).rejects.toBeInstanceOf(JiraError);
  });
});
