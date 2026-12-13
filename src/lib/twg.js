// Teamwork Graph client for Unjam (CONCEPT.md sections 2.1 and 5.2).
// The GraphQL query function is injected, so this module never imports
// @forge/api and can be tested with a fake. The queryFn contract:
//   queryFn(queryText, variables, operationName) => { status, ok, json }
//   - json is the raw GraphQL body: { data?, errors? }
//
// Hard-won API facts encoded here:
//   - Every query needs an operation name of the form [company]_[operation];
//     without one the API answers HTTP 200 carrying a DataFetchingException,
//     so errors[] must always be checked, never just res.ok.
//   - Pages hold at most 25 rows; a page may be short while hasNextPage is
//     still true, so loop until hasNextPage is false.
//   - A rate-limited call can answer with 0 rows; that means "unreadable",
//     not "empty".
//   - Missing scopes silently drop rows, so callers must treat partial
//     results as possibly incomplete (see notes).
//
// TwgClient methods NEVER throw for partial failure: they return
// { items, notes, readable }, with notes explaining every unreadable
// source in plain language. Notes never contain account ids, team ids,
// or raw GraphQL error text: they are shown to users, agents, and MCP
// clients as-is. `readable` is false only when the call itself failed;
// an empty-but-successful result is readable here, and callers decide
// what empty rows mean for their signal (see candidates.js: empty
// workload rows are treated as unreadable, because missing scopes
// silently drop work-item rows; empty team rows are a measured
// "in no team yet", normal on a fresh site).
//
// One exception to "never throws": a Forge consent error
// (NEEDS_AUTHENTICATION_ERR) is re-thrown untouched, so the surface
// that supports a consent prompt can show it (see src/lib/consent.js).
import { throwIfNeedsAuth } from './consent.js';

export const OP_PREFIX = 'unjam_';

// Curated GraphQL queries (CONCEPT.md section 2.1). `OP` is a placeholder
// replaced with the real operation name at call time, because the operation
// name must appear both in the document and as the operationName argument.
export const Q = {
  userTeams: `query OP($userId: ID!, $first: Int, $after: String) {
  atlassianUserInTeams(userId: $userId, first: $first, after: $after) {
    edges { node { ... on AtlassianTeam { id } } }
    pageInfo { hasNextPage endCursor }
  }
}`,
  assignedWork: `query OP($userId: ID!, $first: Int, $after: String) {
  atlassianUserAssignedJiraWorkItems(userId: $userId, first: $first, after: $after) {
    edges { node { ... on JiraWorkItem { key status { name } } } }
    pageInfo { hasNextPage endCursor }
  }
}`,
  workItemComments: `query OP($id: ID!, $since: String!, $first: Int, $after: String) {
  jiraWorkItemComments(id: $id, since: $since, first: $first, after: $after) {
    edges { node { ... on JiraWorkItemComment { createdAt author { name ... on AtlassianUser { accountId } } } } }
    pageInfo { hasNextPage endCursor }
  }
}`,
};

export function userAri(accountId) {
  return `ari:cloud:identity::user/${accountId}`;
}

export function workItemAri(cloudId, numericIssueId) {
  // NOTE: the cloud-id segment is COLON-separated (ari:cloud:jira:<cloudId>:
  // issue/<id>), matching the app ARI shape ari:cloud:ecosystem::app/<uuid>.
  // A slash after "jira" (ari:cloud:jira/<cloudId>:...) is rejected by the
  // Teamwork Graph API as "Invalid ARI string" (found live 14 Nov 2026).
  return `ari:cloud:jira:${cloudId}:issue/${numericIssueId}`;
}

// Open-status check for Teamwork Graph status names (CONCEPT.md section 2.1).
export function isOpenStatus(statusName) {
  return !/^(done|closed|resolved)$/i.test(String(statusName ?? ''));
}

const TRANSIENT_RE = /RATE_LIMIT|THROTTL|429|502|503|504/i;
const TRANSIENT_STATUSES = new Set([429, 502, 503, 504]);
const MAX_RETRIES = 3;
const PAGE_SIZE = 25;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function backoffMs(attempt) {
  return Math.min(1200, 200 * 2 ** attempt) + Math.floor(Math.random() * 250);
}

function withOperationName(query, opName) {
  return query.replace('query OP(', `query ${opName}(`);
}

// One GraphQL call with retries for transient errors.
// Returns { ok, data, error, ms }. Never throws.
export async function twg(queryFn, opName, query, variables) {
  const started = Date.now();
  const queryText = withOperationName(query, opName);
  let lastError = 'Unknown Teamwork Graph error';
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    let res;
    try {
      res = await queryFn(queryText, variables, opName);
    } catch (err) {
      // A Forge consent error must reach the caller untouched, so the
      // surface can show the consent prompt (see src/lib/consent.js).
      throwIfNeedsAuth(err);
      lastError = err?.message ?? String(err);
      if (attempt < MAX_RETRIES) {
        await sleep(backoffMs(attempt));
        continue;
      }
      return { ok: false, data: null, error: lastError, ms: Date.now() - started };
    }

    const json = res?.json ?? {};
    const errors = Array.isArray(json.errors) ? json.errors : [];
    const transientStatus = TRANSIENT_STATUSES.has(res?.status);

    // HTTP 200 can still carry errors (e.g. DataFetchingException) — the
    // errors array is the authority, not the status code.
    if (errors.length > 0) {
      const message = errors.map((e) => e?.message ?? 'GraphQL error').join('; ');
      const transient =
        TRANSIENT_RE.test(message) || errors.some((e) => TRANSIENT_RE.test(e?.extensions?.code ?? ''));
      lastError = message;
      if ((transient || transientStatus) && attempt < MAX_RETRIES) {
        await sleep(backoffMs(attempt));
        continue;
      }
      return { ok: false, data: null, error: message, ms: Date.now() - started };
    }

    if (!res?.ok || transientStatus) {
      lastError = `Teamwork Graph request failed with status ${res?.status ?? 'unknown'}`;
      if (transientStatus && attempt < MAX_RETRIES) {
        await sleep(backoffMs(attempt));
        continue;
      }
      return { ok: false, data: null, error: lastError, ms: Date.now() - started };
    }

    return { ok: true, data: json.data ?? null, error: null, ms: Date.now() - started };
  }
  return { ok: false, data: null, error: lastError, ms: Date.now() - started };
}

// Page through a connection field (25 rows/page) until hasNextPage is false
// or maxPages is reached. Returns { ok, nodes, complete, error }.
// `complete` is false when the page limit stopped the walk, or when a page
// failed. A page that returns 0 rows while claiming more pages exist is
// treated as unreadable (a rate-limited call can answer with 0 rows),
// not as an empty result.
export async function twgAll(queryFn, opName, query, variables, field, maxPages = 4) {
  const nodes = [];
  let after;
  for (let page = 0; page < maxPages; page += 1) {
    const pageVariables = { ...variables, first: PAGE_SIZE };
    if (after) pageVariables.after = after;
    const result = await twg(queryFn, opName, query, pageVariables);
    if (!result.ok) {
      return { ok: false, nodes, complete: false, error: result.error };
    }
    const connection = result.data?.[field];
    const edges = connection?.edges ?? [];
    const pageInfo = connection?.pageInfo ?? {};
    if (edges.length === 0 && pageInfo.hasNextPage) {
      return {
        ok: false,
        nodes,
        complete: false,
        error:
          'Teamwork Graph returned an empty page while more results were expected (possible rate limit)',
      };
    }
    for (const edge of edges) {
      if (edge?.node) nodes.push(edge.node);
    }
    if (!pageInfo.hasNextPage) {
      return { ok: true, nodes, complete: true, error: null };
    }
    if (!pageInfo.endCursor) {
      return { ok: true, nodes, complete: true, error: null };
    }
    after = pageInfo.endCursor;
  }
  return { ok: true, nodes, complete: false, error: null };
}

export class TwgClient {
  constructor(queryFn) {
    if (typeof queryFn !== 'function') {
      throw new TypeError('TwgClient requires a query function');
    }
    this.queryFn = queryFn;
  }

  async getAssignedWork(accountId, { maxPages = 1 } = {}) {
    const result = await twgAll(
      this.queryFn,
      `${OP_PREFIX}assignedWork`,
      Q.assignedWork,
      { userId: userAri(accountId) },
      'atlassianUserAssignedJiraWorkItems',
      maxPages,
    );
    const items = result.nodes.map((n) => ({
      key: n.key,
      status: n.status?.name ?? null,
    }));
    const notes = [];
    if (!result.ok) notes.push('Assigned work could not be read from the Teamwork Graph.');
    else if (!result.complete) {
      notes.push('Assigned work may be incomplete because the page limit was reached.');
    }
    return { items, notes, readable: result.ok };
  }

  async getCommenters(issueAri, { sinceDays = 90 } = {}) {
    if (!issueAri) {
      return {
        items: [],
        notes: ['Comment history could not be read because the site id is unavailable.'],
        readable: false,
      };
    }
    const result = await twgAll(
      this.queryFn,
      `${OP_PREFIX}workItemComments`,
      Q.workItemComments,
      { id: issueAri, since: `P${sinceDays}D` },
      'jiraWorkItemComments',
      4,
    );
    const byAccount = new Map();
    for (const node of result.nodes) {
      const accountId = node?.author?.accountId;
      if (!accountId) continue;
      const existing = byAccount.get(accountId) ?? {
        accountId,
        displayName: node.author.name ?? 'Unknown',
        count: 0,
        lastAt: null,
      };
      existing.count += 1;
      if (node.createdAt && (!existing.lastAt || node.createdAt > existing.lastAt)) {
        existing.lastAt = node.createdAt;
      }
      byAccount.set(accountId, existing);
    }
    const items = [...byAccount.values()].sort(
      (a, b) => b.count - a.count || String(b.lastAt ?? '').localeCompare(String(a.lastAt ?? '')),
    );
    const notes = [];
    if (!result.ok) notes.push('Comment history could not be read from the Teamwork Graph.');
    else if (!result.complete) {
      notes.push('Comment history may be incomplete because the page limit was reached.');
    }
    return { items, notes, readable: result.ok };
  }

  async getUserTeams(accountId) {
    const result = await twgAll(
      this.queryFn,
      `${OP_PREFIX}userTeams`,
      Q.userTeams,
      { userId: userAri(accountId) },
      'atlassianUserInTeams',
      4,
    );
    const items = result.nodes.map((n) => ({ id: n.id }));
    const notes = [];
    if (!result.ok) notes.push('Team membership could not be read from the Teamwork Graph.');
    else if (!result.complete) {
      notes.push('Team membership may be incomplete because the page limit was reached.');
    }
    return { items, notes, readable: result.ok };
  }
}
