// Forge-clients stand-in for scripts/smoke.mjs.
//
// src/index.js builds live Forge clients through forge-clients.js,
// which imports @forge/api and cannot run in plain Node. The smoke
// resolve hook redirects that module here instead. Only the surface
// the exercised handler needs is provided: getRequestStatus checks
// issue visibility as the invoking user, so getIssue knows the
// smoke issues that are "visible" and answers 404 for anything else,
// the way Jira does for issues the user cannot see. Visible issues
// carry the same IDs and creation dates as the smoke scenario, so
// tracking identity validation sees the issues the request was sent for.

const VISIBLE = {
  'ORB-42': { id: '10042', created: '2026-12-04T00:00:00.000Z' },
  'ORB-45': { id: '10045', created: '2026-12-06T00:00:00.000Z' },
  'ORB-31': { id: '10031', created: '2026-12-02T00:00:00.000Z' },
};

function fakeJira() {
  return {
    async getIssue(key) {
      if (VISIBLE[key]) return { key, ...VISIBLE[key] };
      const err = new Error('Issue does not exist or you do not have permission to see it.');
      err.status = 404;
      throw err;
    },
  };
}

export function asUserJira() {
  return fakeJira();
}

export function asAppJira() {
  return fakeJira();
}

export function asUserTwg() {
  return {};
}
