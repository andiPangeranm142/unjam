// Admin authorisation tests (src/lib/permissions.js) plus the Jira
// client methods behind it: getMyPermissions and ambiguity-safe
// person search.
import { adminError, checkAdmin } from '../src/lib/permissions.js';
import { JiraClient } from '../src/lib/jira.js';
import { NEEDS_AUTHENTICATION_ERR } from '../src/lib/consent.js';

function fakeJiraWithPermissions(permissions) {
  return { async getMyPermissions() { return permissions; } };
}

describe('checkAdmin', () => {
  test('a site admin passes the site-wide check', async () => {
    const check = await checkAdmin(fakeJiraWithPermissions({ siteAdmin: true, projectAdmin: false }));
    expect(check).toMatchObject({ isAdmin: true, siteAdmin: true, checkFailed: false });
  });

  test('a project admin alone does not pass the site-wide check', async () => {
    const check = await checkAdmin(fakeJiraWithPermissions({ siteAdmin: false, projectAdmin: true }));
    expect(check.isAdmin).toBe(false);
  });

  test('a project admin passes when the project is named', async () => {
    const check = await checkAdmin(
      fakeJiraWithPermissions({ siteAdmin: false, projectAdmin: true }),
      { projectKey: 'ORB' },
    );
    expect(check.isAdmin).toBe(true);
  });

  test('a non-admin is refused', async () => {
    const check = await checkAdmin(
      fakeJiraWithPermissions({ siteAdmin: false, projectAdmin: false }),
      { projectKey: 'ORB' },
    );
    expect(check.isAdmin).toBe(false);
  });

  test('a failed permission check fails closed', async () => {
    const jira = {
      async getMyPermissions() {
        throw new Error('network down');
      },
    };
    const check = await checkAdmin(jira);
    expect(check).toMatchObject({ isAdmin: false, checkFailed: true });
    expect(adminError('change Unjam settings', check)).toMatch(/Could not verify/);
  });

  test('a consent error propagates instead of failing closed silently', async () => {
    const err = new Error('Authentication Required');
    err.name = NEEDS_AUTHENTICATION_ERR;
    const jira = {
      async getMyPermissions() {
        throw err;
      },
    };
    await expect(checkAdmin(jira)).rejects.toBe(err);
  });

  test('the refusal names the action and the allowed role', () => {
    const message = adminError('load the demo data', { checkFailed: false }, 'a Jira site admin');
    expect(message).toContain('Only a Jira site admin can load the demo data.');
  });
});

describe('JiraClient.getMyPermissions', () => {
  test('asks for ADMINISTER and ADMINISTER_PROJECTS, scoped to the project when given', async () => {
    const seen = [];
    const client = new JiraClient(async (method, path) => {
      seen.push(path);
      return {
        status: 200,
        ok: true,
        json: {
          permissions: {
            ADMINISTER: { havePermission: true },
            ADMINISTER_PROJECTS: { havePermission: false },
          },
        },
      };
    });
    const result = await client.getMyPermissions({ projectKey: 'orb' });
    expect(result).toEqual({ siteAdmin: true, projectAdmin: false });
    expect(seen[0]).toContain('/rest/api/3/mypermissions?');
    expect(seen[0]).toContain('permissions=ADMINISTER%2CADMINISTER_PROJECTS');
    expect(seen[0]).toContain('projectKey=ORB');
  });

  test('missing permission entries read as false', async () => {
    const client = new JiraClient(async () => ({ status: 200, ok: true, json: {} }));
    expect(await client.getMyPermissions()).toEqual({ siteAdmin: false, projectAdmin: false });
  });
});

describe('JiraClient person search ambiguity', () => {
  function clientWithUsers(users) {
    return new JiraClient(async () => ({ status: 200, ok: true, json: users }));
  }
  const user = (accountId, displayName) => ({
    accountId,
    displayName,
    accountType: 'atlassian',
    active: true,
  });

  test('a unique exact name match wins among partial matches', async () => {
    const client = clientWithUsers([user('u1', 'Priya Nair'), user('u2', 'Priya Sharma')]);
    expect(await client.findPerson('Priya Nair')).toEqual({
      accountId: 'u1',
      displayName: 'Priya Nair',
    });
  });

  test('an ambiguous partial name resolves to nobody, not the first match', async () => {
    const client = clientWithUsers([user('u1', 'Priya Nair'), user('u2', 'Priya Sharma')]);
    expect(await client.findPerson('Priya')).toBeNull();
    expect(await client.searchPeople('Priya')).toHaveLength(2);
  });

  test('duplicate exact names are ambiguous too', async () => {
    const client = clientWithUsers([user('u1', 'Alex Kim'), user('u2', 'Alex Kim')]);
    expect(await client.findPerson('Alex Kim')).toBeNull();
  });

  test('a single match is accepted; inactive and app users are ignored', async () => {
    const client = clientWithUsers([
      user('u1', 'Priya Nair'),
      { accountId: 'u2', displayName: 'Priya Bot', accountType: 'app', active: true },
      { accountId: 'u3', displayName: 'Priya Gone', accountType: 'atlassian', active: false },
    ]);
    expect(await client.findPerson('Priya')).toEqual({
      accountId: 'u1',
      displayName: 'Priya Nair',
    });
  });
});
