// Demo data loader for Unjam (docs/DEMO_DATA.md).
// Adds the fictional ORB (Orbit Mobile) scenario to an existing empty
// project with key ORB, through the Jira REST API, as the user who clicks
// the button: five issues and four "is blocked by" links. It never creates
// the project itself: creating a project needs the
// manage:jira-configuration scope, which Unjam does not declare, so the
// user creates the empty ORB project first (about 30 seconds, see
// docs/JUDGE_SETUP.md section 2). Pure apart from the injected Jira
// client, so it is unit-testable with a fake.
//
// Safety rules:
//  - Never overwrites existing data. When project ORB already holds open
//    issues, nothing is created and the call reports `alreadyExists`.
//  - When ORB does not exist yet, nothing is created and the call reports
//    `projectMissing`, so the UI can tell the user to create the empty
//    project first.
//  - When ORB exists but is empty, only the issues and links are created.
//  - Assignees are resolved by display name via findPerson. When a name
//    cannot be resolved (for example a single-user site), the clicking
//    user is used instead when their account id is known; otherwise the
//    issue is left unassigned and the fallback is noted.
//  - Labels carry the expertise signal; components are not set because
//    they need project-specific component ids (labels alone are enough,
//    per DEMO_DATA.md). The reporter is the creating user: Jira does not
//    let the loader set another reporter without the Modify Reporter
//    permission, and a failed reporter would fail the whole create.
//  - Moving the crash and payments issues to In Progress is best effort:
//    when the project workflow has no such transition, the issues stay in
//    To Do and the result notes it. The ranking does not depend on status.
//  - Each spec has a stable scenario id (release, crash, payments, ...).
//    The live issue keys are assigned by Jira when the issues are created
//    (ORB-1..ORB-5 in a fresh empty project, higher numbers when the
//    project already held issues) and are never assumed: every later step
//    (transitions, links) uses the keys returned by createIssue. An early
//    version used the keys of the original demo project (ORB-45 and
//    friends) for the links and transitions, which failed live on a fresh
//    project with "Issue does not exist or you do not have permission to
//    see it" after the five issues had already been created.
import { throwIfNeedsAuth } from './consent.js';

export const DEMO_PROJECT = Object.freeze({ key: 'ORB', name: 'Orbit Mobile' });

// dueOffsetDays is relative to the day the data is created (day 0 = today).
// status is the target status after creation ('To Do' is the create default).
// id is the stable scenario id, used to wire links and transitions to the
// keys Jira actually returns; it is never a live issue key.
export const DEMO_ISSUES = Object.freeze([
  Object.freeze({
    id: 'release',
    summary: 'Release 4.2 to the App Store',
    issueType: 'Task',
    priority: 'High',
    status: 'To Do',
    assigneeName: 'Maya Chen',
    reporterName: 'Sofia Marino',
    labels: ['release'],
    dueOffsetDays: 5,
  }),
  Object.freeze({
    id: 'crash',
    summary: 'Checkout crashes on iOS 19 when applying promo codes',
    issueType: 'Bug',
    priority: 'Highest',
    status: 'In Progress',
    assigneeName: 'Maya Chen',
    reporterName: 'Sofia Marino',
    labels: ['ios'],
    dueOffsetDays: 3,
  }),
  Object.freeze({
    id: 'payments',
    summary: 'Payments API returns rate-limit errors under load',
    issueType: 'Bug',
    priority: 'High',
    status: 'In Progress',
    assigneeName: 'Priya Nair',
    reporterName: 'Maya Chen',
    labels: ['payments'],
    dueOffsetDays: 4,
  }),
  Object.freeze({
    id: 'apple-pay',
    summary: 'Add Apple Pay as a checkout option',
    issueType: 'Story',
    priority: 'Medium',
    status: 'To Do',
    assigneeName: 'Jonas Weber',
    reporterName: 'Maya Chen',
    labels: ['payments'],
    dueOffsetDays: 10,
  }),
  Object.freeze({
    id: 'legal',
    summary: 'Legal approval for new payment terms',
    issueType: 'Task',
    priority: 'Medium',
    status: 'To Do',
    assigneeName: null,
    reporterName: 'Jonas Weber',
    labels: ['legal'],
    dueOffsetDays: -2,
  }),
]);

// [waiting issue, blocker] pairs, each a link of type "is blocked by" on
// the waiting issue. The pairs use scenario ids, resolved to the live keys
// returned by createIssue at link time.
export const DEMO_LINKS = Object.freeze([
  Object.freeze(['release', 'crash']),
  Object.freeze(['crash', 'payments']),
  Object.freeze(['apple-pay', 'payments']),
  Object.freeze(['apple-pay', 'legal']),
]);

// The project page offers the button only when the board is truly empty:
// no open issues at all. A project with open (even unblocked) issues
// already has real data, so demo data is never offered next to it.
export function shouldShowDemoButton(boardResult) {
  return (boardResult?.totalOpen ?? 0) === 0;
}

function dueDateIso(now, offsetDays) {
  const date = new Date(now);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

function isNotFound(err) {
  return err?.status === 404;
}

export async function loadDemoData(jira, { now = new Date(), fallbackAccountId = null } = {}) {
  const notes = [];
  const createdIssues = [];
  const createdLinks = [];

  // Guard: never seed into a project that already has open issues.
  let projectExists = false;
  try {
    await jira.getProject(DEMO_PROJECT.key);
    projectExists = true;
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
  if (projectExists) {
    const { issues } = await jira.searchProjectOpenIssues(DEMO_PROJECT.key, { maxResults: 1 });
    if (issues.length > 0) {
      return {
        created: false,
        alreadyExists: true,
        projectMissing: false,
        issues: [],
        links: [],
        notes: [
          `Project ${DEMO_PROJECT.key} already has open issues, so no demo data was created. ` +
            'Delete those issues (or the project) first if you want the clean demo scenario.',
        ],
      };
    }
    notes.push(`Project ${DEMO_PROJECT.key} already exists and is empty, so the demo issues were added to it.`);
  } else {
    // Option C: the loader never creates the project. Creating a project
    // needs manage:jira-configuration, which Unjam does not declare, so
    // the call stops here and the UI tells the user to create the empty
    // ORB project first. Nothing is written in this branch.
    return {
      created: false,
      alreadyExists: false,
      projectMissing: true,
      issues: [],
      links: [],
      notes: [],
    };
  }

  // Resolve assignees by name once; the clicking user is the fallback
  // when a demo name has no matching account on this site.
  const assigneeIds = new Map();
  const names = [...new Set(DEMO_ISSUES.map((i) => i.assigneeName).filter(Boolean))];
  for (const name of names) {
    let person = null;
    try {
      person = await jira.findPerson(name);
    } catch (err) {
      throwIfNeedsAuth(err);
      person = null;
    }
    if (person?.accountId) {
      assigneeIds.set(name, person.accountId);
    } else if (fallbackAccountId) {
      assigneeIds.set(name, fallbackAccountId);
      notes.push(
        `No Jira user matches "${name}", so their demo issues were assigned to you instead.`,
      );
    } else {
      notes.push(`No Jira user matches "${name}", so their demo issues were left unassigned.`);
    }
  }

  // Create the issues first, in scenario order, and remember the live key
  // Jira assigned to each scenario id. Nothing below may use a spec key
  // directly: on a fresh empty project Jira assigns ORB-1..ORB-5, and any
  // assumed key would fail the links with "Issue does not exist".
  const keyById = new Map();
  for (const spec of DEMO_ISSUES) {
    let created;
    try {
      created = await jira.createIssue({
        projectKey: DEMO_PROJECT.key,
        summary: spec.summary,
        issueType: spec.issueType,
        priority: spec.priority,
        assigneeAccountId: spec.assigneeName ? (assigneeIds.get(spec.assigneeName) ?? null) : null,
        labels: spec.labels,
        duedate: dueDateIso(now, spec.dueOffsetDays),
      });
    } catch (err) {
      throwIfNeedsAuth(err);
      throw new Error(`Could not create the demo issue "${spec.summary}": ${err.message}`);
    }
    if (!created?.key) {
      throw new Error(
        `Jira did not return a key for the created demo issue "${spec.summary}", ` +
          'so the demo links could not be created.',
      );
    }
    keyById.set(spec.id, created.key);
    createdIssues.push(created.key);
    if (spec.status && spec.status !== 'To Do') {
      try {
        await jira.transitionIssueToStatus(created.key, spec.status);
      } catch (err) {
        throwIfNeedsAuth(err);
        notes.push(
          `${created.key} could not be moved to ${spec.status} automatically. ` +
            'Move it manually if you want the exact demo statuses.',
        );
      }
    }
  }

  for (const [waitingId, blockerId] of DEMO_LINKS) {
    const waitingKey = keyById.get(waitingId);
    const blockerKey = keyById.get(blockerId);
    try {
      await jira.createIssueLink({ waitingKey, blockerKey });
    } catch (err) {
      throwIfNeedsAuth(err);
      throw new Error(
        `Could not link ${waitingKey} as blocked by ${blockerKey}: ${err.message}`,
      );
    }
    createdLinks.push({ waitingKey, blockerKey });
  }

  notes.push(
    'Demo issues are reported by you (the user who loaded them). ' +
      'Labels carry the expertise signal; no components were set.',
  );

  return {
    created: true,
    alreadyExists: false,
    projectMissing: false,
    issues: createdIssues,
    links: createdLinks,
    notes,
  };
}
