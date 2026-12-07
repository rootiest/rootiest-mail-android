// A fresh RootiestID sign-in for managed keys (rootiest-wks docs/key-backup.md,
// "Unlocking with RootiestID"). The app makes a PKCE verifier (S256), a nonce
// and a state, and opens RootiestID's authorize URL in a Custom Tab with
// rootiest-wks's client id (from the key release `status`), its own
// `dev.rootiest.mail://key-release/callback`, `prompt=login` and `max_age=0`,
// so RootiestID asks for the member's passkey even when they are signed in.
// The app never redeems the code: it hands the code, verifier, nonce and
// redirect URI to rootiest-wks (api/key-release-server.ts), which holds the
// client secret.

import * as WebBrowser from 'expo-web-browser';
import { generateCodeChallenge, generateCodeVerifier } from '../totp-login';
import { randomHex } from '../random';
import { ROOTIEST_KEY_RELEASE_REDIRECT_URI } from '../rootiest';
import type { SignInConfig, SignInProof } from '../../api/key-release-server';

/**
 * - `denied`: the member cancelled at RootiestID, or it refused.
 * - `cancelled`: the member closed the browser.
 * - `failed`: RootiestID answered with an error, or something else went wrong.
 */
export type SignInFailure = 'denied' | 'cancelled' | 'failed';

export class SignInError extends Error {
  constructor(public readonly reason: SignInFailure) {
    super(`RootiestID sign-in: ${reason}`);
    this.name = 'SignInError';
  }
}

/** RootiestID's authorize URL for one sign-in. */
export function authorizeUrl(config: SignInConfig, flow: { state: string; nonce: string; challenge: string; redirectUri: string }): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: flow.redirectUri,
    scope: config.scope,
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: flow.challenge,
    code_challenge_method: 'S256',
    prompt: 'login',
    max_age: '0',
  });
  return `${config.authorizeUrl}${config.authorizeUrl.includes('?') ? '&' : '?'}${params.toString()}`;
}

function callbackParams(url: string): URLSearchParams {
  const q = url.indexOf('?');
  const h = url.indexOf('#');
  const params = new URLSearchParams(q >= 0 ? url.slice(q + 1, h > q ? h : undefined) : '');
  if (h >= 0) {
    for (const [k, v] of new URLSearchParams(url.slice(h + 1))) if (!params.has(k)) params.set(k, v);
  }
  return params;
}

/**
 * Open a RootiestID sign-in and wait for its code. Resolves with what
 * rootiest-wks needs to redeem it; rejects with SignInError. The session is
 * ephemeral, so it never quietly reuses the browser's RootiestID cookie.
 */
export async function signInToRootiestId(config: SignInConfig): Promise<SignInProof> {
  const verifier = generateCodeVerifier();
  const nonce = randomHex(16);
  const state = randomHex(16);
  const redirectUri = ROOTIEST_KEY_RELEASE_REDIRECT_URI;
  const url = authorizeUrl(config, { state, nonce, challenge: generateCodeChallenge(verifier), redirectUri });
  let result: WebBrowser.WebBrowserAuthSessionResult;
  try {
    result = await WebBrowser.openAuthSessionAsync(url, redirectUri, { preferEphemeralSession: true });
  } catch {
    throw new SignInError('failed');
  }
  if (result.type === 'cancel' || result.type === 'dismiss') throw new SignInError('cancelled');
  if (result.type !== 'success' || !result.url) throw new SignInError('failed');
  const cb = callbackParams(result.url);
  // Only a callback with this sign-in's state counts, an error too.
  if (cb.get('state') !== state) throw new SignInError('failed');
  const error = cb.get('error');
  if (error) throw new SignInError(error === 'access_denied' || error === 'login_required' ? 'denied' : 'failed');
  const code = cb.get('code');
  if (!code) throw new SignInError('failed');
  return { code, verifier, nonce, redirectUri };
}
