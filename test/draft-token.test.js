// Draft confirmation token tests (src/lib/draft-token.js).
// The token is the server-side proof that a draft was shown before a
// send: bound to issue, blocker, unblocker, and exact draft wording,
// short-lived, and single-use.
import {
  DRAFT_TOKEN_TTL_MS,
  draftTokenError,
  hashDraftText,
  issueDraftToken,
  validateDraftToken,
} from '../src/lib/draft-token.js';
import { makeMapStorage } from './helpers.js';

const NOW = new Date('2026-12-12T10:00:00.000Z');
const BINDING = {
  issueKey: 'ORB-45',
  blockerKey: 'ORB-31',
  unblockerAccountId: 'u-priya',
  draftText: 'Hi @Priya Nair, ORB-45 is blocked by ORB-31.',
};

describe('draft tokens', () => {
  test('a freshly issued token validates for its exact binding', async () => {
    const storage = makeMapStorage();
    const token = await issueDraftToken(storage, { ...BINDING, now: NOW });
    expect(typeof token).toBe('string');
    const result = await validateDraftToken(storage, token, { ...BINDING, now: NOW });
    expect(result).toEqual({ ok: true });
  });

  test('a token is single-use: the second validation fails', async () => {
    const storage = makeMapStorage();
    const token = await issueDraftToken(storage, { ...BINDING, now: NOW });
    expect((await validateDraftToken(storage, token, { ...BINDING, now: NOW })).ok).toBe(true);
    const second = await validateDraftToken(storage, token, { ...BINDING, now: NOW });
    expect(second).toEqual({ ok: false, reason: 'unknown' });
  });

  test('missing and unknown tokens are refused', async () => {
    const storage = makeMapStorage();
    expect(await validateDraftToken(storage, null, { ...BINDING, now: NOW })).toEqual({
      ok: false,
      reason: 'missing',
    });
    expect(await validateDraftToken(storage, 'dt_nope', { ...BINDING, now: NOW })).toEqual({
      ok: false,
      reason: 'unknown',
    });
  });

  test('an expired token is refused and deleted', async () => {
    const storage = makeMapStorage();
    const token = await issueDraftToken(storage, { ...BINDING, now: NOW });
    const later = new Date(NOW.getTime() + DRAFT_TOKEN_TTL_MS + 1000);
    expect(await validateDraftToken(storage, token, { ...BINDING, now: later })).toEqual({
      ok: false,
      reason: 'expired',
    });
    // Deleted on sight: even rewinding the clock cannot revive it.
    expect((await validateDraftToken(storage, token, { ...BINDING, now: NOW })).ok).toBe(false);
  });

  test('a token cannot be replayed for a different person, blocker, issue, or wording', async () => {
    for (const change of [
      { unblockerAccountId: 'u-maya' },
      { blockerKey: 'ORB-27' },
      { issueKey: 'ORB-38' },
      { draftText: 'Different wording entirely.' },
    ]) {
      const storage = makeMapStorage();
      const token = await issueDraftToken(storage, { ...BINDING, now: NOW });
      const result = await validateDraftToken(storage, token, { ...BINDING, ...change, now: NOW });
      expect(result).toEqual({ ok: false, reason: 'mismatch' });
    }
  });

  test('hashDraftText distinguishes wording and length', () => {
    expect(hashDraftText('abc')).not.toBe(hashDraftText('abd'));
    expect(hashDraftText('abc')).not.toBe(hashDraftText('abcd'));
    expect(hashDraftText('abc')).toBe(hashDraftText('abc'));
  });

  test('error messages explain the recovery without banned wording', () => {
    for (const reason of ['missing', 'unknown', 'expired', 'mismatch']) {
      const message = draftTokenError(reason);
      expect(message).toMatch(/nothing was sent/);
      expect(message).not.toContain('—');
      expect(message).not.toMatch(/updat/i);
    }
  });
});
