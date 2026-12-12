// Blocker-chain traversal for Unjam (CONCEPT.md section 5.3).
// Breadth-first walk over inward 'Blocks' issue links, cycle-safe, with
// depth and node caps so a tangled project cannot blow up a Rovo call.
//
// Honesty contract: anything that stops the trace from being complete
// is reported structurally, not just in prose, so callers can show a
// partial state instead of a false all-clear:
//  - `unreadable`: blocker keys that could not be read (skipped).
//  - `truncated`: the node cap stopped the walk.
//  - `cycle`: a blocker link loops back to an ancestor (or the start).
//  - `depthLimited`: open blockers at the depth cap link deeper.
// Notes are plain language for users and agents: no raw API error text.
import { throwIfNeedsAuth } from './consent.js';

// Keys of the issues blocking this issue ("is blocked by" from this issue's
// point of view: type 'Blocks', direction 'inward').
export function blockerKeysOf(issue) {
  return (issue?.issueLinks ?? [])
    .filter((l) => l.direction === 'inward' && String(l.type).toLowerCase() === 'blocks')
    .map((l) => l.linkedKey);
}

const MAX_WAITING_LOOKUPS = 10;

// Trace the blockers of issueKey.
// Returns { chain, notes, unreadable, truncated, cycle, depthLimited }.
// chain holds ChainNodes (Issue + depth, waitingCount, blockedByKeys);
// the starting issue itself (depth 0) is NOT in the chain. Done nodes
// are recorded but never expanded. waitingCount is filled (via
// jira.countWaitingOn) for at most the first 10 open blockers; the rest
// keep waitingCount null with a note. A single unreadable blocker is
// noted, recorded in `unreadable`, and skipped; only a failure to read
// the starting issue throws.
export async function traceBlockers(jira, issueKey, { maxDepth = 3, maxNodes = 25 } = {}) {
  const notes = [];
  const chain = [];
  const unreadable = [];
  let truncated = false;
  let cycle = false;
  let depthLimited = false;
  const visited = new Set([issueKey]);
  // Parent of each queued/visited key, for cycle detection: a link to
  // an ancestor (or back to the start) is a cycle, while a link to an
  // already-visited non-ancestor is just a shared blocker (a diamond),
  // which is normal and not reported.
  const parentOf = new Map();

  const isAncestor = (key, ofKey) => {
    let current = ofKey;
    while (current) {
      if (current === key) return true;
      current = parentOf.get(current);
    }
    return false;
  };

  const start = await jira.getIssue(issueKey);
  const queue = [];
  for (const key of blockerKeysOf(start)) {
    if (!visited.has(key)) {
      visited.add(key);
      parentOf.set(key, issueKey);
      queue.push({ key, depth: 1 });
    } else if (key === issueKey && !cycle) {
      cycle = true;
      notes.push(
        `The blocker chain loops back to ${issueKey}; the cycle was not followed further.`,
      );
    }
  }

  while (queue.length > 0) {
    if (chain.length >= maxNodes) {
      truncated = true;
      notes.push(`Blocker chain truncated at ${maxNodes} nodes`);
      break;
    }
    const { key, depth } = queue.shift();
    let node;
    try {
      node = await jira.getIssue(key);
    } catch (err) {
      throwIfNeedsAuth(err);
      unreadable.push(key);
      notes.push(`Blocker ${key} could not be read, so the chain may be incomplete.`);
      continue;
    }
    const blockedByKeys = blockerKeysOf(node);
    chain.push({ ...node, depth, waitingCount: null, blockedByKeys });
    if (node.statusCategory === 'done') continue;
    for (const nextKey of blockedByKeys) {
      if (!visited.has(nextKey)) {
        if (depth < maxDepth) {
          visited.add(nextKey);
          parentOf.set(nextKey, key);
          queue.push({ key: nextKey, depth: depth + 1 });
        } else if (!depthLimited) {
          depthLimited = true;
          notes.push(
            `The blocker chain continues past the depth limit of ${maxDepth} hops; ` +
              'deeper blockers were not traced.',
          );
        }
      } else if (!cycle && isAncestor(nextKey, key)) {
        cycle = true;
        notes.push(
          `The blocker chain loops back to ${nextKey}; the cycle was not followed further.`,
        );
      }
    }
  }

  let lookups = 0;
  let skipped = 0;
  for (const node of chain) {
    if (node.statusCategory === 'done') continue;
    if (lookups >= MAX_WAITING_LOOKUPS) {
      skipped += 1;
      continue;
    }
    lookups += 1;
    try {
      node.waitingCount = await jira.countWaitingOn(node.key);
    } catch (err) {
      throwIfNeedsAuth(err);
      node.waitingCount = null;
      notes.push(`Waiting count for ${node.key} could not be read.`);
    }
  }
  if (skipped > 0) {
    notes.push(`Waiting counts skipped for ${skipped} blocker(s) (lookup limit ${MAX_WAITING_LOOKUPS})`);
  }

  return { chain, notes, unreadable, truncated, cycle, depthLimited };
}
