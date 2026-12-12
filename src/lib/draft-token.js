// Draft confirmation tokens: server-side proof that a draft was shown
// before a request is sent.
//
// Confirmation-before-send used to be a prompt instruction only: the
// agent was told to show the draft and ask, but nothing stopped a send
// that skipped the draft entirely (a model shortcut, an MCP client
// calling send directly, a stale conversation). Now the draft step
// issues a short-lived token bound to the waiting issue, the blocker,
// the unblocker, and a hash of the exact draft text. The send step
// requires that token, validates the binding against the freshly
// rebuilt draft, and consumes it, so:
//   - no draft shown, no send;
//   - a draft for a different person, blocker, or wording cannot be
//     replayed into a different send;
//   - one confirmation sends exactly once.
// If the plan changed between draft and send (different primary
// blocker, different top unblocker, different draft text), validation
// fails and the caller must draft again and reconfirm. That is the
// point: the text that was confirmed is the text that gets posted.
//
// Storage is injected ({ get, set, delete }, async, string keys, JSON
// values) so this module stays testable without @forge/api. Tokens
// live under `draft-token:<token>` and expire after 30 minutes;
// expired or consumed tokens are deleted on sight.

export const DRAFT_TOKEN_TTL_MS = 30 * 60 * 1000;

function tokenKey(token) {
  return `draft-token:${token}`;
}

// FNV-1a hash of the draft text. Not a security boundary (the token
// itself is the secret); it only binds the token to the exact wording.
export function hashDraftText(text) {
  const value = String(text ?? '');
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${hash.toString(16)}:${value.length}`;
}

function randomToken() {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `dt_${uuid.replace(/-/g, '')}`;
  // Fallback for runtimes without WebCrypto: 128 bits from Math.random
  // is weaker, but the token is short-lived and single-use.
  let hex = '';
  for (let i = 0; i < 32; i += 1) {
    hex += Math.floor(Math.random() * 16).toString(16);
  }
  return `dt_${hex}`;
}

// Issue a token for one confirmed draft. Returns the token string.
export async function issueDraftToken(
  storage,
  { issueKey, blockerKey, unblockerAccountId, draftText, now = new Date() },
) {
  const token = randomToken();
  const issuedAtMs = new Date(now).getTime();
  await storage.set(tokenKey(token), {
    issueKey,
    blockerKey,
    unblockerAccountId,
    draftHash: hashDraftText(draftText),
    issuedAt: new Date(issuedAtMs).toISOString(),
    expiresAt: new Date(issuedAtMs + DRAFT_TOKEN_TTL_MS).toISOString(),
  });
  return token;
}

// Validate (and by default consume) a token against the send it is
// presented for. Returns { ok: true } or { ok: false, reason } with
// reason 'missing' | 'unknown' | 'expired' | 'mismatch'. A token is
// deleted on any validation attempt that finds it, so a mismatched or
// expired token cannot be probed repeatedly.
export async function validateDraftToken(
  storage,
  token,
  { issueKey, blockerKey, unblockerAccountId, draftText, now = new Date(), consume = true } = {},
) {
  if (!token || typeof token !== 'string') return { ok: false, reason: 'missing' };
  const record = await storage.get(tokenKey(token));
  if (!record) return { ok: false, reason: 'unknown' };
  if (consume) await storage.delete(tokenKey(token));
  if (new Date(now).getTime() > Date.parse(record.expiresAt)) {
    return { ok: false, reason: 'expired' };
  }
  const matches =
    record.issueKey === issueKey &&
    record.blockerKey === blockerKey &&
    record.unblockerAccountId === unblockerAccountId &&
    record.draftHash === hashDraftText(draftText);
  if (!matches) return { ok: false, reason: 'mismatch' };
  return { ok: true };
}

// Plain-language error for a failed validation, shared by the panel
// resolver and the agent/MCP actions so every surface explains the
// same recovery: draft again, show it, confirm, send.
export function draftTokenError(reason) {
  if (reason === 'expired') {
    return (
      'The confirmed draft has expired, so nothing was sent. ' +
      'Draft the request again, show it for confirmation, then send.'
    );
  }
  if (reason === 'mismatch') {
    return (
      'The confirmed draft no longer matches this request (the blocker, ' +
      'the person, or the wording changed), so nothing was sent. ' +
      'Draft the request again, show it for confirmation, then send.'
    );
  }
  return (
    'No confirmed draft was provided, so nothing was sent. ' +
    'Draft the request first, show it for confirmation, then send with its draft token.'
  );
}
