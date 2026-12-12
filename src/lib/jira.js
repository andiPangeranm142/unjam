// Jira REST client for Unjam (CONCEPT.md sections 2.3 and 5.1).
// The HTTP fetcher is injected, so this module never imports @forge/api and
// can be tested with a fake. The fetcher contract:
//   fetcher(method, path, body|null) => { status, ok, json }
//   - method: 'GET' | 'POST'
//   - path: full path including query string
//   - body: object for POST, null otherwise
//   - the fetcher does NOT throw for HTTP error statuses; this client
//     converts them into JiraError. It MAY throw for network failures,
//     which this client also converts into JiraError.
//
// Security: every dynamic path/query part is encodeURIComponent-encoded and
// issue keys are validated against a strict regex before use, so no caller
// input can break out of its intended position in a path or JQL string.
import { throwIfNeedsAuth } from './consent.js';

export class JiraError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'JiraError';
    this.status = status;
  }
}

const ISSUE_KEY_RE = /^[A-Z][A-Z0-9]+-\d+$/;
const PROJECT_KEY_RE = /^[A-Z][A-Z0-9]+$/;

// Fields fetched for a fully normalized Issue (CONCEPT.md section 5.1).
const ISSUE_FIELDS = [
  'summary',
  'status',
  'assignee',
  'reporter',
  'created',
  'updated',
  'duedate',
  'priority',
  'project',
  'components',
  'labels',
  'issuelinks',
].join(',');

// getResolvedSimilar additionally needs the resolution date for recency
// weighting, so it fetches resolutiondate too.
const RESOLVED_FIELDS = `${ISSUE_FIELDS},resolutiondate`;

export function validateIssueKey(key) {
  const normalized = String(key ?? '').toUpperCase().trim();
  if (!ISSUE_KEY_RE.test(normalized)) {
    throw new JiraError(400, `Invalid issue key: ${key}`);
  }
  return normalized;
}

export function validateProjectKey(key) {
  const normalized = String(key ?? '').toUpperCase().trim();
  if (!PROJECT_KEY_RE.test(normalized)) {
    throw new JiraError(400, `Invalid project key: ${key}`);
  }
  return normalized;
}

// Escape a value for use inside a double-quoted JQL string literal.
function jqlString(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function normalizePerson(person) {
  if (!person) return null;
  return {
    accountId: person.accountId ?? null,
    displayName: person.displayName ?? 'Unknown',
    ...(person.avatarUrls?.['48x48'] ? { avatarUrl: person.avatarUrls['48x48'] } : {}),
  };
}

// Normalize one raw issuelink. From this issue's point of view, a link whose
// linked issue is the inwardIssue has direction 'inward'; "is blocked by"
// therefore reads as { type: 'Blocks', direction: 'inward' }.
function normalizeIssueLink(link) {
  const type = link?.type?.name ?? 'Unknown';
  if (link?.inwardIssue?.key) {
    return { type, direction: 'inward', linkedKey: link.inwardIssue.key };
  }
  if (link?.outwardIssue?.key) {
    return { type, direction: 'outward', linkedKey: link.outwardIssue.key };
  }
  return null;
}

export function normalizeIssue(raw) {
  const fields = raw?.fields ?? {};
  return {
    key: raw.key,
    id: raw.id ?? null,
    summary: fields.summary ?? '',
    status: fields.status?.name ?? 'Unknown',
    statusCategory: fields.status?.statusCategory?.key ?? 'new',
    assignee: normalizePerson(fields.assignee),
    reporter: normalizePerson(fields.reporter),
    created: fields.created ?? null,
    updated: fields.updated ?? null,
    duedate: fields.duedate ?? null,
    resolved: fields.resolutiondate ?? null,
    priority: fields.priority?.name ?? null,
    projectKey: fields.project?.key ?? (raw.key ? raw.key.split('-')[0] : null),
    components: (fields.components ?? []).map((c) => c.name),
    labels: [...(fields.labels ?? [])],
    issueLinks: (fields.issuelinks ?? []).map(normalizeIssueLink).filter(Boolean),
  };
}

export class JiraClient {
  constructor(fetcher) {
    if (typeof fetcher !== 'function') {
      throw new TypeError('JiraClient requires a fetcher function');
    }
    this.fetcher = fetcher;
  }

  async request(method, path, body = null) {
    let res;
    try {
      res = await this.fetcher(method, path, body);
    } catch (err) {
      // A Forge consent error must reach the caller untouched: wrapping it
      // in JiraError would rename it to "JiraError" and hide the consent
      // prompt (see src/lib/consent.js).
      throwIfNeedsAuth(err);
      throw new JiraError(0, `Jira request failed: ${err?.message ?? String(err)}`);
    }
    if (!res?.ok) {
      const message =
        res?.json?.errorMessages?.join('; ') ||
        res?.json?.message ||
        `Jira request failed with status ${res?.status ?? 'unknown'}`;
      throw new JiraError(res?.status ?? 0, message);
    }
    return res.json;
  }

  async getIssue(key) {
    const validKey = validateIssueKey(key);
    const json = await this.request(
      'GET',
      `/rest/api/3/issue/${encodeURIComponent(validKey)}?fields=${encodeURIComponent(ISSUE_FIELDS)}`,
    );
    return normalizeIssue(json);
  }

  // POST /rest/api/3/search/jql (the legacy GET /search endpoint was removed
  // in September 2025). Pages via nextPageToken; truncated is true when more
  // pages exist but maxPages was reached.
  async searchJql(jql, { fields = ISSUE_FIELDS, maxResults = 50, maxPages = 2 } = {}) {
    if (!jql || !String(jql).trim()) {
      throw new JiraError(400, 'JQL must not be empty');
    }
    const fieldList = String(fields)
      .split(',')
      .map((f) => f.trim())
      .filter(Boolean);
    const issues = [];
    let nextPageToken = null;
    let truncated = false;
    for (let page = 0; page < maxPages; page += 1) {
      const body = { jql, fields: fieldList, maxResults };
      if (nextPageToken) body.nextPageToken = nextPageToken;
      const json = await this.request('POST', '/rest/api/3/search/jql', body);
      for (const raw of json?.issues ?? []) issues.push(normalizeIssue(raw));
      nextPageToken = json?.nextPageToken ?? null;
      if (!nextPageToken) break;
      if (page === maxPages - 1) truncated = true;
    }
    return { issues, truncated };
  }

  // How many open issues are blocked by the given blocker.
  // VERIFIED on the live dev site 14 Nov 2026 (on corrected demo data):
  // linkedIssues reads the link description from the GIVEN issue's point of
  // view, so "is blocked by" returns the issues BLOCKING key, while
  // "blocks" returns the issues blocked BY key — the waiting ones.
  // countWaitingOn("ORB-3") -> ORB-2, ORB-4 via "blocks"; "is blocked by"
  // returned [] for ORB-3 and [ORB-3] for ORB-2. (An earlier note claiming
  // the opposite was written against inverted demo links and was wrong.)
  // The main chain traversal does NOT depend on it (it uses issuelinks
  // from REST instead).
  async countWaitingOn(blockerKey) {
    const validKey = validateIssueKey(blockerKey);
    const jql = `issue in linkedIssues("${validKey}", "blocks") AND statusCategory != Done`;
    const { issues } = await this.searchJql(jql, { fields: 'key', maxResults: 50, maxPages: 1 });
    return issues.length;
  }

  // Recently resolved issues in the same project sharing a component or
  // label with the given issue (expertise signal). Falls back to any
  // resolved issue in the project when the issue has neither.
  async getResolvedSimilar(issue, { maxResults = 25 } = {}) {
    const projectKey = validateProjectKey(issue?.projectKey);
    const clauses = [];
    if (issue?.components?.length) {
      clauses.push(`component in (${issue.components.map(jqlString).join(', ')})`);
    }
    if (issue?.labels?.length) {
      clauses.push(`labels in (${issue.labels.map(jqlString).join(', ')})`);
    }
    const similarity = clauses.length ? ` AND (${clauses.join(' OR ')})` : '';
    const jql = `project = "${projectKey}" AND statusCategory = Done${similarity} ORDER BY resolved DESC`;
    const { issues } = await this.searchJql(jql, { fields: RESOLVED_FIELDS, maxResults, maxPages: 1 });
    return issues;
  }

  async searchProjectOpenIssues(projectKey, { maxResults = 100, maxPages = 2 } = {}) {
    const validKey = validateProjectKey(projectKey);
    const jql = `project = "${validKey}" AND statusCategory != Done ORDER BY updated DESC`;
    return this.searchJql(jql, { fields: ISSUE_FIELDS, maxResults, maxPages });
  }

  async postComment(issueKey, adfBody) {
    const validKey = validateIssueKey(issueKey);
    const json = await this.request(
      'POST',
      `/rest/api/3/issue/${encodeURIComponent(validKey)}/comment`,
      { body: adfBody },
    );
    return { id: String(json.id) };
  }

  async getProject(projectKey) {
    const validKey = validateProjectKey(projectKey);
    const json = await this.request(
      'GET',
      `/rest/api/3/project/${encodeURIComponent(validKey)}`,
    );
    return {
      id: json?.id ? String(json.id) : null,
      key: json?.key ?? validKey,
      name: json?.name ?? validKey,
      // Non-subtask issue type names available in the project, for the
      // demo loader preflight. Empty when the response carries none.
      issueTypes: (json?.issueTypes ?? [])
        .filter((type) => type && !type.subtask && type.name)
        .map((type) => type.name),
    };
  }

  // Priority names configured on the site (demo loader preflight).
  async getPriorities() {
    const json = await this.request('GET', '/rest/api/3/priority');
    return (Array.isArray(json) ? json : []).map((p) => p?.name).filter(Boolean);
  }

  // The invoking user's admin permissions, for server-side authorisation
  // of privileged resolver methods (src/lib/permissions.js). ADMINISTER
  // is the site-admin permission; ADMINISTER_PROJECTS is checked against the
  // given project when one is provided.
  async getMyPermissions({ projectKey = null } = {}) {
    const params = new URLSearchParams({ permissions: 'ADMINISTER,ADMINISTER_PROJECTS' });
    if (projectKey) params.set('projectKey', validateProjectKey(projectKey));
    const json = await this.request('GET', `/rest/api/3/mypermissions?${params.toString()}`);
    const permissions = json?.permissions ?? {};
    return {
      siteAdmin: permissions.ADMINISTER?.havePermission === true,
      projectAdmin: permissions.ADMINISTER_PROJECTS?.havePermission === true,
    };
  }

  // POST /rest/api/3/issue. Assignee, priority, labels, and due date are
  // sent only when provided. The reporter is deliberately NOT set: the
  // creating user becomes the reporter, which is the safe default on any
  // site (setting a reporter needs the Modify Reporter permission and
  // fails the whole create when it is missing).
  async createIssue({ projectKey, summary, issueType, priority = null, assigneeAccountId = null, labels = [], duedate = null } = {}) {
    const validKey = validateProjectKey(projectKey);
    if (!summary || !String(summary).trim()) {
      throw new JiraError(400, 'Issue summary must not be empty');
    }
    if (!issueType || !String(issueType).trim()) {
      throw new JiraError(400, 'Issue type must not be empty');
    }
    const fields = {
      project: { key: validKey },
      summary: String(summary).trim(),
      issuetype: { name: String(issueType).trim() },
    };
    if (priority) fields.priority = { name: String(priority).trim() };
    if (assigneeAccountId) fields.assignee = { accountId: assigneeAccountId };
    if (Array.isArray(labels) && labels.length > 0) fields.labels = [...labels];
    if (duedate) fields.duedate = duedate;
    const json = await this.request('POST', '/rest/api/3/issue', { fields });
    return { id: json?.id ? String(json.id) : null, key: json?.key ?? null };
  }

  // POST /rest/api/3/issueLink. For the link type 'Blocks', the INWARD
  // issue is the blocker and the OUTWARD issue is the waiting one:
  // "is blocked by" is the inward description, "blocks" the outward
  // one. Verified live 8 Dec 2026 on the dev site: posting the waiting
  // issue as inwardIssue made Jira show every link backwards (ORB-2
  // showed "blocks: ORB-3" and "is blocked by: ORB-1", the exact
  // reverse of the demo scenario), so the blocker goes inward and the
  // waiting issue outward. The chain traversal reads blockers the same
  // way (src/lib/chain.js: inward 'Blocks' links).
  async createIssueLink({ waitingKey, blockerKey } = {}) {
    const waiting = validateIssueKey(waitingKey);
    const blocker = validateIssueKey(blockerKey);
    const json = await this.request('POST', '/rest/api/3/issueLink', {
      type: { name: 'Blocks' },
      inwardIssue: { key: blocker },
      outwardIssue: { key: waiting },
    });
    return { id: json?.id ? String(json.id) : null };
  }

  // Transitions available for an issue, with their destination statuses.
  async getTransitions(issueKey) {
    const validKey = validateIssueKey(issueKey);
    const json = await this.request(
      'GET',
      `/rest/api/3/issue/${encodeURIComponent(validKey)}/transitions`,
    );
    return Array.isArray(json?.transitions) ? json.transitions : [];
  }

  // Move an issue to the named status via its matching transition.
  // Throws when no transition leads to that status, so the caller can
  // decide whether the move matters (demo seeding treats it as a note,
  // not a failure).
  async transitionIssueToStatus(issueKey, statusName) {
    const validKey = validateIssueKey(issueKey);
    const target = String(statusName ?? '').trim().toLowerCase();
    if (!target) throw new JiraError(400, 'Status name must not be empty');
    const transitions = await this.getTransitions(validKey);
    const match = transitions.find((t) => String(t?.to?.name ?? '').toLowerCase() === target);
    if (!match?.id) {
      throw new JiraError(400, `No transition to status "${statusName}" is available for ${validKey}`);
    }
    await this.request(
      'POST',
      `/rest/api/3/issue/${encodeURIComponent(validKey)}/transitions`,
      { transition: { id: String(match.id) } },
    );
    return { issueKey: validKey, status: statusName };
  }

  // Active Atlassian users matching the search text, best matches first
  // as Jira returns them. Callers that mention a person must not pick
  // from this list silently when it is ambiguous (see findPerson).
  async searchPeople(text) {
    const query = String(text ?? '').trim();
    if (!query) return [];
    const json = await this.request(
      'GET',
      `/rest/api/3/user/search?query=${encodeURIComponent(query)}&maxResults=10`,
    );
    const users = Array.isArray(json) ? json : [];
    return users
      .filter((u) => u.accountType === 'atlassian' && u.active && u.accountId)
      .map((u) => ({ accountId: u.accountId, displayName: u.displayName }));
  }

  // Resolve a name to exactly one person, or null. A unique exact
  // display-name match wins; a single match of any kind is accepted;
  // anything ambiguous returns null instead of silently mentioning a
  // possibly wrong person. Callers that need the ambiguity detail use
  // searchPeople.
  async findPerson(text) {
    const query = String(text ?? '').trim();
    if (!query) return null;
    const matches = await this.searchPeople(query);
    if (matches.length === 0) return null;
    const exact = matches.filter(
      (u) => String(u.displayName ?? '').trim().toLowerCase() === query.toLowerCase(),
    );
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) return null;
    return matches.length === 1 ? matches[0] : null;
  }

  // Never throws for an ordinary lookup failure: falls back to the raw
  // accountId. A Forge consent error still propagates, so the consent
  // prompt is not swallowed (see src/lib/consent.js).
  async personName(accountId) {
    try {
      const json = await this.request(
        'GET',
        `/rest/api/3/user?accountId=${encodeURIComponent(accountId)}`,
      );
      return json?.displayName ?? accountId;
    } catch (err) {
      throwIfNeedsAuth(err);
      return accountId;
    }
  }
}
