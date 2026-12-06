import { describe, it, expect, vi, beforeEach } from 'vitest';

// The RootiestID sign-in for managed keys: the authorize URL, PKCE, and the
// callback, which counts only with this sign-in's state.

const browser = vi.hoisted(() => ({ openAuthSessionAsync: vi.fn(), maybeCompleteAuthSession: vi.fn() }));
vi.mock('expo-web-browser', () => browser);

import { authorizeUrl, signInToRootiestId, SignInError } from '../key-release-sign-in';
import { generateCodeChallenge } from '../../totp-login';

const CONFIG = { authorizeUrl: 'https://auth.rootiest.dev/authorize', clientId: 'wks-client', scope: 'openid profile' };

/** Answer the browser with a callback carrying the opened URL's state (or `state`). */
function callback(params: Record<string, string>, state?: string) {
  browser.openAuthSessionAsync.mockImplementation(async (url: string, redirect: string) => {
    const q = new URL(url).searchParams;
    const cb = new URLSearchParams({ state: state ?? q.get('state')!, ...params });
    return { type: 'success', url: `${redirect}?${cb.toString()}` };
  });
}

async function reason(promise: Promise<unknown>, expected: string) {
  await expect(promise).rejects.toSatisfy((err: unknown) => err instanceof SignInError && err.reason === expected);
}

beforeEach(() => vi.clearAllMocks());

describe('the authorize URL', () => {
  it('asks for a fresh sign-in with PKCE and a nonce', () => {
    const url = new URL(authorizeUrl(CONFIG, { state: 's', nonce: 'n', challenge: 'c', redirectUri: 'dev.rootiest.mail://key-release/callback' }));
    expect(url.origin + url.pathname).toBe(CONFIG.authorizeUrl);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code', client_id: 'wks-client', redirect_uri: 'dev.rootiest.mail://key-release/callback',
      scope: 'openid profile', state: 's', nonce: 'n', code_challenge: 'c', code_challenge_method: 'S256',
      prompt: 'login', max_age: '0',
    });
  });
});

describe('signing in', () => {
  it('opens an ephemeral session and resolves with what the service needs', async () => {
    callback({ code: 'the-code' });
    const proof = await signInToRootiestId(CONFIG);
    const [url, redirect, options] = browser.openAuthSessionAsync.mock.calls[0];
    expect(redirect).toBe('dev.rootiest.mail://key-release/callback');
    expect(options).toEqual({ preferEphemeralSession: true });
    const q = new URL(url).searchParams;
    expect(proof.code).toBe('the-code');
    expect(proof.redirectUri).toBe(redirect);
    expect(proof.nonce).toBe(q.get('nonce'));
    expect(generateCodeChallenge(proof.verifier)).toBe(q.get('code_challenge'));
    expect(proof.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('refuses a callback of another sign-in', async () => {
    callback({ code: 'stolen' }, 'someone-elses-state');
    await reason(signInToRootiestId(CONFIG), 'failed');
  });

  it('tells a cancelled, denied or failed sign-in apart', async () => {
    browser.openAuthSessionAsync.mockResolvedValue({ type: 'cancel' });
    await reason(signInToRootiestId(CONFIG), 'cancelled');
    callback({ error: 'access_denied' });
    await reason(signInToRootiestId(CONFIG), 'denied');
    callback({ error: 'server_error' });
    await reason(signInToRootiestId(CONFIG), 'failed');
    callback({});
    await reason(signInToRootiestId(CONFIG), 'failed');
    browser.openAuthSessionAsync.mockRejectedValue(new Error('no browser'));
    await reason(signInToRootiestId(CONFIG), 'failed');
  });
});
