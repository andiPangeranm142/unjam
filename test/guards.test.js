// Send-guard tests for the resolver (panel) and action (Rovo/MCP)
// handlers: admin gates, confirmation-token enforcement, duplicate-send
// refusal, tracking visibility, ambiguity, and input limits.
//
// Both handler modules are imported with @forge/resolver, @forge/kvs,
// and forge-clients stubbed, following test/consent-error.test.js. The
// scenario is ORB-45 blocked by ORB-31, owned by Priya Nair.
import { jest } from '@jest/globals';
import { FakeJira, FakeTwg, blocksLink, makeIssue, makePerson } from './helpers.js';

const store = new Map();
const jiraHolder = { current: null };
const twgHolder = { current: null };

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

jest.unstable_mockModule('../src/lib/forge-clients.js', () => ({
  asUserJira: () => jiraHolder.current,
  asUserTwg: () => twgHolder.current,
  asAppJira: () => jiraHolder.current,
}));

const { handler } = await import('../src/resolver.js');
const { draftUnblockRequest, sendUnblockRequest } = await import('../src/index.js');

const priya = makePerson('u-priya', 'Priya Nair');
const maya = makePerson('u-maya', 'Maya Chen');

function setup({ permissions = { siteAdmin: true, projectAdmin: true } } = {}) {
  store.clear();
  const waiting = makeIssue({
    key: 'ORB-45',
    summary: 'Release 4.2 to the App Store',
    reporter: maya,
    assignee: maya,
    issueLinks: [blocksLink('ORB-31')],
  });
  const blocker = makeIssue({
    key: 'ORB-31',
    summary: 'Payments API returns rate-limit errors under load',
    assignee: priya,
    reporter: maya,
    issueLinks: [],
  });
  const jira = new FakeJira([waiting, blocker]);
  jira.permissions = permissions;
  jira.peopleDirectory = [priya, maya];
  jiraHolder.current = jira;
  twgHolder.current = new FakeTwg({
    assignedWork: { 'u-priya': [{ key: 'ORB-99', status: 'In Progress' }] },
    teams: { 'u-priya': [{ id: 'team-mobile' }], 'u-maya': [{ id: 'team-mobile' }] },
  });
  return jira;
}

const panelReq = (payload) => ({ payload, context: { accountId: 'u-maya', cloudId: 'cloud-1' } });

describe('resolver admin gates', () => {
  test('a non-admin cannot save settings, run the watch, or list tracked requests', async () => {
    setup({ permissions: { siteAdmin: false, projectAdmin: false } });
    const save = await handler.saveSettings(panelReq({ settings: { slaHours: 24 } }));
    expect(save.error).toMatch(/Only a Jira site admin/);
    const watch = await handler.runWatchNow(panelReq({}));
    expect(watch.error).toMatch(/Only a Jira site admin/);
    const tracked = await handler.getTrackedRequests(panelReq({}));
    expect(tracked.error).toMatch(/Only a Jira site admin/);
    const settings = await handler.getSettings(panelReq({}));
    expect(settings.error).toMatch(/Only a Jira site admin/);
  });

  test('a project admin of ORB can load demo data, a non-admin cannot', async () => {
    setup({ permissions: { siteAdmin: false, projectAdmin: false } });
    const refused = await handler.loadDemoData(panelReq({}));
    expect(refused.error).toMatch(/project admin of ORB/);

    setup({ permissions: { siteAdmin: false, projectAdmin: true } });
    // FakeJira.getProject succeeds and the project has open issues in
    // the fake search, so the loader reports alreadyExists; the point
    // is the admin gate let the call through.
    const allowed = await handler.loadDemoData(panelReq({}));
    expect(allowed.error).toBeUndefined();
  });

  test('a site admin can save settings', async () => {
    setup();
    const save = await handler.saveSettings(
      panelReq({ settings: { slaHours: 24, followUpEnabled: true, criticalThreshold: 75 } }),
    );
    expect(save.error).toBeUndefined();
    expect(save.settings.slaHours).toBe(24);
  });
});

describe('resolver send guards', () => {
  test('the shown draft token sends exactly once', async () => {
    const jira = setup();
    const plan = await handler.getUnblockPlan(panelReq({ issueKey: 'ORB-45' }));
    expect(plan.draft.token).toBeTruthy();

    const sent = await handler.sendRequest(
      panelReq({
        issueKey: 'ORB-45',
        blockerKey: 'ORB-31',
        unblockerAccountId: 'u-priya',
        draftToken: plan.draft.token,
      }),
    );
    expect(sent.error).toBeUndefined();
    expect(sent.posted.issueKey).toBe('ORB-31');
    expect(sent.tracking).toBeTruthy();
    expect(jira.comments).toHaveLength(1);

    // Same token again: duplicate refusal fires first, no second comment.
    const again = await handler.sendRequest(
      panelReq({
        issueKey: 'ORB-45',
        blockerKey: 'ORB-31',
        unblockerAccountId: 'u-priya',
        draftToken: plan.draft.token,
      }),
    );
    expect(again.error).toMatch(/already sent/);
    expect(jira.comments).toHaveLength(1);
  });

  test('a send without a draft token is refused and posts nothing', async () => {
    const jira = setup();
    const result = await handler.sendRequest(
      panelReq({ issueKey: 'ORB-45', blockerKey: 'ORB-31', unblockerAccountId: 'u-priya' }),
    );
    expect(result.error).toMatch(/No confirmed draft/);
    expect(jira.comments).toHaveLength(0);
  });

  test('a token for one person cannot send to another', async () => {
    const jira = setup();
    const plan = await handler.getUnblockPlan(panelReq({ issueKey: 'ORB-45' }));
    const result = await handler.sendRequest(
      panelReq({
        issueKey: 'ORB-45',
        blockerKey: 'ORB-31',
        unblockerAccountId: 'u-maya',
        draftToken: plan.draft.token,
      }),
    );
    expect(result.error).toMatch(/no longer matches/);
    expect(jira.comments).toHaveLength(0);
  });

  test('getDraft issues a token for a chosen candidate and refuses while tracked', async () => {
    const jira = setup();
    const draft = await handler.getDraft(
      panelReq({ issueKey: 'ORB-45', unblockerAccountId: 'u-maya' }),
    );
    expect(draft.error).toBeUndefined();
    expect(draft.draftText).toContain('@Maya Chen');
    expect(draft.draftToken).toBeTruthy();

    const sent = await handler.sendRequest(
      panelReq({
        issueKey: 'ORB-45',
        blockerKey: 'ORB-31',
        unblockerAccountId: 'u-maya',
        draftToken: draft.draftToken,
      }),
    );
    expect(sent.error).toBeUndefined();
    expect(jira.comments).toHaveLength(1);

    const secondDraft = await handler.getDraft(
      panelReq({ issueKey: 'ORB-45', unblockerAccountId: 'u-priya' }),
    );
    expect(secondDraft.error).toMatch(/already sent/);
  });

  test('explicit resend replaces tracking; a plain duplicate keeps the original SLA', async () => {
    const jira = setup();
    const plan = await handler.getUnblockPlan(panelReq({ issueKey: 'ORB-45' }));
    const first = await handler.sendRequest(
      panelReq({
        issueKey: 'ORB-45',
        blockerKey: 'ORB-31',
        unblockerAccountId: 'u-priya',
        draftToken: plan.draft.token,
      }),
    );
    const firstRequestedAt = first.tracking.requestedAt;

    const plan2 = await handler.getUnblockPlan(panelReq({ issueKey: 'ORB-45' }));
    const duplicate = await handler.sendRequest(
      panelReq({
        issueKey: 'ORB-45',
        blockerKey: 'ORB-31',
        unblockerAccountId: 'u-priya',
        draftToken: plan2.draft.token,
      }),
    );
    expect(duplicate.error).toMatch(/already sent/);
    expect(duplicate.tracking.requestedAt).toBe(firstRequestedAt);
    expect(jira.comments).toHaveLength(1);

    const plan3 = await handler.getUnblockPlan(panelReq({ issueKey: 'ORB-45' }));
    const resent = await handler.sendRequest(
      panelReq({
        issueKey: 'ORB-45',
        blockerKey: 'ORB-31',
        unblockerAccountId: 'u-priya',
        draftToken: plan3.draft.token,
        resend: true,
      }),
    );
    expect(resent.error).toBeUndefined();
    expect(jira.comments).toHaveLength(2);
  });

  test('an over-long message is refused before anything posts', async () => {
    const jira = setup();
    const plan = await handler.getUnblockPlan(panelReq({ issueKey: 'ORB-45' }));
    const result = await handler.sendRequest(
      panelReq({
        issueKey: 'ORB-45',
        blockerKey: 'ORB-31',
        unblockerAccountId: 'u-priya',
        draftToken: plan.draft.token,
        message: 'x'.repeat(1001),
      }),
    );
    expect(result.error).toMatch(/at most 1000 characters/);
    expect(jira.comments).toHaveLength(0);
  });
});

describe('resolver getTracking visibility', () => {
  test('an unseen issue reveals no tracking data; a lowercase key still works', async () => {
    const jira = setup();
    const plan = await handler.getUnblockPlan(panelReq({ issueKey: 'ORB-45' }));
    await handler.sendRequest(
      panelReq({
        issueKey: 'ORB-45',
        blockerKey: 'ORB-31',
        unblockerAccountId: 'u-priya',
        draftToken: plan.draft.token,
      }),
    );

    const lower = await handler.getTracking(panelReq({ issueKey: 'orb-45' }));
    expect(lower.tracking?.issueKey).toBe('ORB-45');

    jira.failGet.add('ORB-45');
    const unseen = await handler.getTracking(panelReq({ issueKey: 'ORB-45' }));
    expect(unseen.error).toMatch(/may not have permission/);
    expect(unseen.tracking).toBeUndefined();
  });
});

describe('action send guards (Rovo / MCP)', () => {
  const actionPayload = (extra = {}) => ({
    issueKey: 'ORB-45',
    context: { cloudId: 'cloud-1', accountId: 'u-maya' },
    ...extra,
  });

  test('draft issues a token; send requires it; duplicate needs explicit resend', async () => {
    const jira = setup();

    const noToken = await sendUnblockRequest(actionPayload());
    expect(noToken.error).toMatch(/No confirmed draft/);
    expect(jira.comments).toHaveLength(0);

    const draft = await draftUnblockRequest(actionPayload());
    expect(draft.draftToken).toBeTruthy();
    expect(draft.draftText).toContain('@Priya Nair');

    const sent = await sendUnblockRequest(actionPayload({ draftToken: draft.draftToken }));
    expect(sent.error).toBeUndefined();
    expect(sent.posted.issueKey).toBe('ORB-31');
    expect(jira.comments).toHaveLength(1);

    const draft2 = await draftUnblockRequest(actionPayload());
    const duplicate = await sendUnblockRequest(actionPayload({ draftToken: draft2.draftToken }));
    expect(duplicate.error).toMatch(/already sent/);
    expect(jira.comments).toHaveLength(1);

    const draft3 = await draftUnblockRequest(actionPayload());
    const resent = await sendUnblockRequest(
      actionPayload({ draftToken: draft3.draftToken, resend: true }),
    );
    expect(resent.error).toBeUndefined();
    expect(jira.comments).toHaveLength(2);
  });

  test('an ambiguous unblocker name is refused with the matches named', async () => {
    const jira = setup();
    jira.peopleDirectory = [
      makePerson('u-priya-1', 'Priya Nair'),
      makePerson('u-priya-2', 'Priya Sharma'),
    ];
    // Remove Priya from the candidate list so name resolution falls
    // through to user search: make the blocker unassigned.
    jira.byKey.get('ORB-31').assignee = null;
    jira.byKey.get('ORB-31').reporter = null;

    const draft = await draftUnblockRequest(actionPayload({ unblocker: 'Priya' }));
    expect(draft.error).toMatch(/More than one Jira user matches "Priya"/);
    expect(draft.error).toContain('Priya Nair');
    expect(draft.error).toContain('Priya Sharma');
    expect(jira.comments).toHaveLength(0);
  });

  test('input limits are enforced on message and unblocker', async () => {
    setup();
    const longMessage = await sendUnblockRequest(
      actionPayload({ message: 'x'.repeat(1001), draftToken: 'dt_x' }),
    );
    expect(longMessage.error).toMatch(/at most 1000 characters/);
    const longName = await draftUnblockRequest(actionPayload({ unblocker: 'x'.repeat(101) }));
    expect(longName.error).toMatch(/at most 100 characters/);
  });
});

describe('ghost tracking records', () => {
  function seedGhost() {
    // A record sent for a previous ORB-45 (different numeric ID) before
    // the project was deleted and recreated.
    store.set('track:ORB-45', {
      issueKey: 'ORB-45',
      issueId: '90045',
      blockerKey: 'ORB-31',
      blockerId: '90031',
      unblockerAccountId: 'u-priya',
      unblockerName: 'Priya Nair',
      requestedAt: '2026-12-10T00:00:00.000Z',
      slaHours: 48,
      escalatedAt: '2026-12-12T00:00:00.000Z',
      status: 'escalated',
    });
    store.set('track:index', ['ORB-45']);
  }

  test('a ghost never blocks a panel send, and the new record carries the live IDs', async () => {
    const jira = setup();
    seedGhost();
    const plan = await handler.getUnblockPlan(panelReq({ issueKey: 'ORB-45' }));
    expect(plan.tracking).toBeNull();

    const sent = await handler.sendRequest(
      panelReq({
        issueKey: 'ORB-45',
        blockerKey: 'ORB-31',
        unblockerAccountId: 'u-priya',
        draftToken: plan.draft.token,
      }),
    );
    expect(sent.error).toBeUndefined();
    expect(jira.comments).toHaveLength(1);
    expect(sent.tracking.issueId).toBe(jira.byKey.get('ORB-45').id);
    expect(sent.tracking.blockerId).toBe(jira.byKey.get('ORB-31').id);
    expect(sent.tracking.status).toBe('waiting');
  });

  test('a ghost never blocks an action send', async () => {
    const jira = setup();
    seedGhost();
    const draft = await draftUnblockRequest({
      issueKey: 'ORB-45',
      context: { cloudId: 'cloud-1', accountId: 'u-maya' },
    });
    const sent = await sendUnblockRequest({
      issueKey: 'ORB-45',
      draftToken: draft.draftToken,
      context: { cloudId: 'cloud-1', accountId: 'u-maya' },
    });
    expect(sent.error).toBeUndefined();
    expect(jira.comments).toHaveLength(1);
    expect(sent.tracking.issueId).toBe(jira.byKey.get('ORB-45').id);
  });

  test('the admin tracked list removes ghosts instead of listing them', async () => {
    setup();
    seedGhost();
    const listed = await handler.getTrackedRequests(panelReq({}));
    expect(listed.error).toBeUndefined();
    expect(listed.requests).toEqual([]);
    expect(store.has('track:ORB-45')).toBe(false);
  });
});

describe('admin clear tracking escape hatch', () => {
  test('a non-admin cannot clear tracking; a site admin can', async () => {
    const jira = setup();
    const plan = await handler.getUnblockPlan(panelReq({ issueKey: 'ORB-45' }));
    await handler.sendRequest(
      panelReq({
        issueKey: 'ORB-45',
        blockerKey: 'ORB-31',
        unblockerAccountId: 'u-priya',
        draftToken: plan.draft.token,
      }),
    );
    expect(store.has('track:ORB-45')).toBe(true);

    jira.permissions = { siteAdmin: false, projectAdmin: true };
    const refused = await handler.clearTrackedRequest(panelReq({ issueKey: 'ORB-45' }));
    expect(refused.error).toMatch(/Only a Jira site admin/);
    expect(store.has('track:ORB-45')).toBe(true);

    jira.permissions = { siteAdmin: true, projectAdmin: true };
    const cleared = await handler.clearTrackedRequest(panelReq({ issueKey: 'orb-45' }));
    expect(cleared).toEqual({ cleared: true, issueKey: 'ORB-45' });
    expect(store.has('track:ORB-45')).toBe(false);
    expect(store.get('track:index')).toEqual([]);

    const again = await handler.clearTrackedRequest(panelReq({ issueKey: 'ORB-45' }));
    expect(again).toEqual({ cleared: false, issueKey: 'ORB-45' });
  });
});

describe('additional message is bound to the confirmed draft', () => {
  const actionPayload = (extra = {}) => ({
    issueKey: 'ORB-45',
    context: { cloudId: 'cloud-1', accountId: 'u-maya' },
    ...extra,
  });

  test('action: a message added only at send time is refused, nothing posts', async () => {
    const jira = setup();
    const draft = await draftUnblockRequest(actionPayload());
    const sent = await sendUnblockRequest(
      actionPayload({ draftToken: draft.draftToken, message: 'Unseen extra wording.' }),
    );
    expect(sent.error).toMatch(/no longer matches/);
    expect(jira.comments).toHaveLength(0);
  });

  test('action: a message drafted, shown, and sent unchanged posts with the draft', async () => {
    const jira = setup();
    const draft = await draftUnblockRequest(
      actionPayload({ message: 'The release train leaves Friday.' }),
    );
    expect(draft.draftText).toContain('The release train leaves Friday.');
    const sent = await sendUnblockRequest(
      actionPayload({ draftToken: draft.draftToken, message: 'The release train leaves Friday.' }),
    );
    expect(sent.error).toBeUndefined();
    expect(jira.comments).toHaveLength(1);
    expect(JSON.stringify(jira.comments[0].adfBody)).toContain('The release train leaves Friday.');
  });

  test('panel: a message added only at send time is refused, nothing posts', async () => {
    const jira = setup();
    const plan = await handler.getUnblockPlan(panelReq({ issueKey: 'ORB-45' }));
    const sent = await handler.sendRequest(
      panelReq({
        issueKey: 'ORB-45',
        blockerKey: 'ORB-31',
        unblockerAccountId: 'u-priya',
        draftToken: plan.draft.token,
        message: 'Unseen extra wording.',
      }),
    );
    expect(sent.error).toMatch(/no longer matches/);
    expect(jira.comments).toHaveLength(0);
  });

  test('panel: getDraft binds the message into the shown draft and token', async () => {
    const jira = setup();
    const draft = await handler.getDraft(
      panelReq({
        issueKey: 'ORB-45',
        unblockerAccountId: 'u-priya',
        message: 'The release train leaves Friday.',
      }),
    );
    expect(draft.draftText).toContain('The release train leaves Friday.');
    const sent = await handler.sendRequest(
      panelReq({
        issueKey: 'ORB-45',
        blockerKey: 'ORB-31',
        unblockerAccountId: 'u-priya',
        draftToken: draft.draftToken,
        message: 'The release train leaves Friday.',
      }),
    );
    expect(sent.error).toBeUndefined();
    expect(jira.comments).toHaveLength(1);
    expect(JSON.stringify(jira.comments[0].adfBody)).toContain('The release train leaves Friday.');
  });
});
