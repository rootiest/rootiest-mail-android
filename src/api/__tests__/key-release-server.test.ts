import { describe, it, expect, vi, beforeEach } from 'vitest';

// Managed keys (rootiest-wks docs/api.md, "Managed keys"): every action is a
// POST with the member's token; the sign-in goes to the service as it came.

const client = vi.hoisted(() => ({
  serverUrl: 'https://mail.rootiest.dev' as string | null,
  usesBearerAuth: true,
  authHeader: 'Bearer member-token',
  ensureFreshToken: vi.fn(async () => undefined),
}));
vi.mock('../jmap-client', () => ({ jmapClient: client }));

import {
  disableManaged, enableManaged, fetchReleaseHistory, fetchReleaseStatus, KeyReleaseError, releasePhrase,
} from '../key-release-server';
import { ROOTIEST_KEY_RELEASE_URL } from '../../lib/rootiest';

const fetchMock = vi.fn();
const answer = (status: number, doc?: unknown) => ({ status, text: async () => (doc === undefined ? '' : JSON.stringify(doc)) });
const PROOF = { code: 'the-code', verifier: 'the-verifier', nonce: 'the-nonce', redirectUri: 'dev.rootiest.mail://key-release/callback' };
const sent = () => JSON.parse(fetchMock.mock.calls[0][1].body);

async function failsWith(promise: Promise<unknown>, status: number, code: string) {
  await expect(promise).rejects.toSatisfy((err: unknown) => err instanceof KeyReleaseError && err.status === status && err.code === code);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
});

describe('key release status', () => {
  it('says whether managed keys are offered, and how to sign in', async () => {
    fetchMock.mockResolvedValue(answer(200, {
      available: true, managed: true, since: '2026-12-05T10:00:00Z',
      sign_in: { authorize_url: 'https://auth.rootiest.dev/authorize', client_id: 'wks', scope: 'openid profile' },
    }));
    expect(await fetchReleaseStatus()).toEqual({
      available: true, managed: true, since: '2026-12-05T10:00:00Z',
      signIn: { authorizeUrl: 'https://auth.rootiest.dev/authorize', clientId: 'wks', scope: 'openid profile' },
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(ROOTIEST_KEY_RELEASE_URL);
    expect(init).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer member-token' } });
    expect(sent()).toEqual({ action: 'status' });
    expect(client.ensureFreshToken).toHaveBeenCalled();
  });

  it('is not offered when the service says so, or gives nothing to sign in with', async () => {
    fetchMock.mockResolvedValue(answer(200, { available: false, managed: false, since: null }));
    expect((await fetchReleaseStatus()).available).toBe(false);
    fetchMock.mockResolvedValue(answer(200, { available: true, managed: false, since: null, sign_in: { authorize_url: '' } }));
    expect((await fetchReleaseStatus()).available).toBe(false);
  });
});

describe('releasing the phrase', () => {
  it('sends the sign-in as the service redeems it, as the app', async () => {
    fetchMock.mockResolvedValue(answer(200, { phrase: 'twelve words', change_token: 'tok', change_token_expires: 'soon' }));
    expect(await releasePhrase(PROOF)).toEqual({ phrase: 'twelve words', since: null, changeToken: 'tok', changeTokenExpires: 'soon' });
    expect(sent()).toEqual({
      action: 'release', client: 'app', code: 'the-code', verifier: 'the-verifier', nonce: 'the-nonce',
      redirect_uri: 'dev.rootiest.mail://key-release/callback',
    });
  });

  it('turns managed mode on with enable', async () => {
    fetchMock.mockResolvedValue(answer(200, { phrase: 'twelve words', since: '2026-12-05T10:00:00Z' }));
    expect((await enableManaged(PROOF)).since).toBe('2026-12-05T10:00:00Z');
    expect(sent().action).toBe('enable');
  });

  it('reports the service\'s refusals with their code', async () => {
    fetchMock.mockResolvedValue(answer(403, { error: 'sign_in_stale' }));
    await failsWith(releasePhrase(PROOF), 403, 'sign_in_stale');
    fetchMock.mockResolvedValue(answer(429, { error: 'rate_limited' }));
    await failsWith(releasePhrase(PROOF), 429, 'rate_limited');
    fetchMock.mockResolvedValue(answer(200, {}));
    await failsWith(releasePhrase(PROOF), 200, 'http_200');
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));
    await failsWith(releasePhrase(PROOF), 0, 'unreachable');
  });
});

describe('turning managed mode off, and the history', () => {
  it('disables with the change token', async () => {
    fetchMock.mockResolvedValue(answer(200, {}));
    await disableManaged('tok');
    expect(sent()).toEqual({ action: 'disable', change_token: 'tok' });
    fetchMock.mockResolvedValue(answer(403, { error: 'bad_change_token' }));
    await failsWith(disableManaged('old'), 403, 'bad_change_token');
  });

  it('lists the events', async () => {
    fetchMock.mockResolvedValue(answer(200, { events: [{ at: '2026-12-05T10:00:00Z', action: 'release', client: 'webmail', result: 'ok' }, 'junk'] }));
    expect(await fetchReleaseHistory()).toEqual([{ at: '2026-12-05T10:00:00Z', action: 'release', client: 'webmail', result: 'ok' }]);
  });
});
