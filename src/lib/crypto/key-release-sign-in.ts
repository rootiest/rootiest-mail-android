// A fresh RootiestID sign-in for managed keys (rootiest-wks docs/key-backup.md,
// "Unlocking with RootiestID"). The app makes a PKCE verifier (S256), a nonce
// and a state, and opens RootiestID's authorize URL in a Custom Tab with
// rootiest-wks's client id (from the key release `status`), its own
// `dev.rootiest.mail://key-release/callback`, `prompt=login` and `max_age=0`,
// so RootiestID asks for the member's passkey even when they are signed in.
// The app never redeems the code: it hands the code, verifier, nonce and
// redirect URI to rootiest-wks (api/key-release-server.ts), which holds the
// client secret.

import { Linking } from 'react-native';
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
 * How long a closed browser waits for the callback before it counts as
 * cancelled. On Android, expo-web-browser races the callback link against
 * the app coming back to the front, and the second can win: the sign-in
 * finished, but the result says "dismiss".
 */
export const CALLBACK_GRACE_MS = 3000;

/**
 * Listen for this sign-in's callback link for as long as it runs, beside
 * expo-web-browser's own listener, so a callback that lost the race above
 * still counts.
 */
function watchForCallback(redirectUri: string): { url: () => string | null; wait: (ms: number) => Promise<string | null>; stop: () => void } {
  let received: string | null = null;
  let wake: (() => void) | null = null;
  const subscription = Linking.addEventListener?.('url', ({ url }: { url: string }) => {
    if (received || !url.startsWith(redirectUri)) return;
    received = url;
    wake?.();
  });
  return {
    url: () => received,
    wait: (ms) => (received ? Promise.resolve(received) : new Promise((resolve) => {
      const timer = setTimeout(() => { wake = null; resolve(received); }, ms);
      wake = () => { clearTimeout(timer); wake = null; resolve(received); };
    })),
    stop: () => subscription?.remove(),
  };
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
  const callback = watchForCallback(redirectUri);
  let returned: string | null;
  try {
    let result: WebBrowser.WebBrowserAuthSessionResult;
    try {
      // createTask: false keeps the Custom Tab in the app's own task. In a task of its own (the default), a passkey
      // prompt from another app (a password manager's own screen) returns to the app's task when it finishes, not
      // to the browser's: expo-web-browser takes the app coming back as the browser being closed, closes the tab
      // and reports "dismiss", and the sign-in never reaches its callback.
      result = await WebBrowser.openAuthSessionAsync(url, redirectUri, { preferEphemeralSession: true, createTask: false });
    } catch {
      throw new SignInError('failed');
    }
    if (result.type === 'success' && result.url) returned = result.url;
    else if (result.type === 'cancel' || result.type === 'dismiss') returned = await callback.wait(CALLBACK_GRACE_MS);
    else throw new SignInError('failed');
  } finally {
    callback.stop();
  }
  if (!returned) throw new SignInError('cancelled');
  const cb = callbackParams(returned);
  // Only a callback with this sign-in's state counts, an error too.
  if (cb.get('state') !== state) throw new SignInError('failed');
  const error = cb.get('error');
  if (error) throw new SignInError(error === 'access_denied' || error === 'login_required' ? 'denied' : 'failed');
  const code = cb.get('code');
  if (!code) throw new SignInError('failed');
  return { code, verifier, nonce, redirectUri };
}
