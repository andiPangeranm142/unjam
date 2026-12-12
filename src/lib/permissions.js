// Server-side admin authorisation for the privileged resolver methods
// (saveSettings, runWatchNow, getTrackedRequests, loadDemoData,
// getSettings).
//
// The admin settings page is only reachable by admins in the Jira UI,
// but resolver methods can be invoked by any signed-in user who can
// reach the app, so the UI gate is not authorisation. Every privileged
// method verifies the invoking user through the Jira permissions API
// (asUser) before doing anything:
//
//   - Site-wide settings, the tracked-request list, and running the
//     watch on demand require a Jira site admin (ADMINISTER).
//   - Loading demo data requires a site admin or a project admin of
//     the ORB demo project (ADMINISTER_PROJECTS), because it writes issues
//     into that project.
//
// Fail closed: when the permission check itself fails, the caller is
// treated as not an admin. The one exception is a Forge consent error,
// which is re-thrown so the consent prompt can show.
import { throwIfNeedsAuth } from './consent.js';

// Returns { isAdmin, siteAdmin, projectAdmin, checkFailed }.
// `projectKey` is optional; without it only the site-admin permission
// decides.
export async function checkAdmin(jira, { projectKey = null } = {}) {
  let permissions;
  try {
    permissions = await jira.getMyPermissions(projectKey ? { projectKey } : {});
  } catch (err) {
    throwIfNeedsAuth(err);
    return { isAdmin: false, siteAdmin: false, projectAdmin: false, checkFailed: true };
  }
  const siteAdmin = permissions?.siteAdmin === true;
  const projectAdmin = permissions?.projectAdmin === true;
  return {
    isAdmin: siteAdmin || (projectKey ? projectAdmin : false),
    siteAdmin,
    projectAdmin,
    checkFailed: false,
  };
}

// Plain-language rejection for a failed check, naming what was refused
// and who may do it. `action` is a verb phrase such as "change Unjam
// settings"; `who` describes the allowed role.
export function adminError(action, check, who = 'a Jira site admin') {
  if (check?.checkFailed) {
    return `Could not verify admin permission, so Unjam did not ${action}. Try again in a minute.`;
  }
  return `Only ${who} can ${action}. Ask a Jira admin if you need this done.`;
}
