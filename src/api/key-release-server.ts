// Managed keys on the server (rootiest-wks docs/api.md, "Managed keys"):
// POST https://wks.rootiest.dev/api/v1/key-release with an `action`, and the
// RootiestID token the app already sends to Stalwart, as for the key backup.
// The actions that hand out the managed phrase or change the mode carry a
// fresh RootiestID sign-in (lib/crypto/key-release-sign-in.ts), which the
// service redeems itself with its client secret. The phrase is kept in memory
// only by the callers, while they use it.

import { jmapClient } from './jmap-client';
import { ROOTIEST_KEY_RELEASE_URL } from '../lib/rootiest';

/** Which client the service records for this app. */
export const RELEASE_CLIENT = 'app';

/** What the app puts in RootiestID's authorize URL. */
export interface SignInConfig {
  authorizeUrl: string;
  clientId: string;
  scope: string;
}

export interface ReleaseStatus {
  /** Managed keys are configured on the server. */
  available: boolean;
  /** The member's key is managed. */
  managed: boolean;
  /** When managed mode was turned on (ISO 8601), or null. */
  since: string | null;
  signIn: SignInConfig | null;
}

/** What the app got back from RootiestID, for the service to redeem. */
export interface SignInProof {
  code: string;
  verifier: string;
  nonce: string;
  redirectUri: string;
}

export interface Released {
  phrase: string;
  since: string | null;
  /** For `disable`, once, within ten minutes; null when the service gave none. */
  changeToken: string | null;
  changeTokenExpires: string | null;
}

export interface ReleaseEvent {
  at: string;
  action: string;
  client: string;
  result: string;
}

/** The service refused or failed; `code` is its error code (docs/api.md) or `http_<status>`. */
export class KeyReleaseError extends Error {
  constructor(public readonly status: number, public readonly code: string) {
    super(`Key release service: ${code}`);
    this.name = 'KeyReleaseError';
  }
}

type Doc = Record<string, unknown> | null;

async function call(body: Record<string, unknown>): Promise<{ status: number; doc: Doc }> {
  let res: Response;
  try {
    await jmapClient.ensureFreshToken();
    res = await fetch(ROOTIEST_KEY_RELEASE_URL, {
      method: 'POST',
      headers: { Authorization: jmapClient.authHeader, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    // Nothing came back from the service.
    throw new KeyReleaseError(0, 'unreachable');
  }
  const text = await res.text().catch(() => '');
  let doc: Doc = null;
  try {
    doc = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    doc = null;
  }
  return { status: res.status, doc };
}

function fail(status: number, doc: Doc): never {
  throw new KeyReleaseError(status, typeof doc?.error === 'string' ? doc.error : `http_${status}`);
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

function proofBody(action: string, proof: SignInProof): Record<string, unknown> {
  return {
    action,
    client: RELEASE_CLIENT,
    code: proof.code,
    verifier: proof.verifier,
    nonce: proof.nonce,
    redirect_uri: proof.redirectUri,
  };
}

function released(status: number, doc: Doc): Released {
  if (status !== 200 || !str(doc?.phrase)) fail(status, doc);
  return {
    phrase: doc!.phrase as string,
    since: str(doc?.since),
    changeToken: str(doc?.change_token),
    changeTokenExpires: str(doc?.change_token_expires),
  };
}

/** Whether managed keys are offered, and whether the member's key is managed. */
export async function fetchReleaseStatus(): Promise<ReleaseStatus> {
  const { status, doc } = await call({ action: 'status' });
  if (status !== 200 || typeof doc?.available !== 'boolean') fail(status, doc);
  const signIn = doc.sign_in && typeof doc.sign_in === 'object' ? (doc.sign_in as Record<string, unknown>) : null;
  const config = signIn && str(signIn.authorize_url) && str(signIn.client_id)
    ? { authorizeUrl: signIn.authorize_url as string, clientId: signIn.client_id as string, scope: str(signIn.scope) ?? 'openid profile' }
    : null;
  return {
    available: doc.available === true && config !== null,
    managed: doc.managed === true,
    since: str(doc.since),
    signIn: config,
  };
}

/** Turn managed mode on (or, when it is on, answer like release) and get the phrase. */
export async function enableManaged(proof: SignInProof): Promise<Released> {
  const { status, doc } = await call(proofBody('enable', proof));
  return released(status, doc);
}

/** The managed phrase, for a fresh sign-in by the member. */
export async function releasePhrase(proof: SignInProof): Promise<Released> {
  const { status, doc } = await call(proofBody('release', proof));
  return released(status, doc);
}

/** Turn managed mode off, with the change token a release gave in the last ten minutes. */
export async function disableManaged(changeToken: string): Promise<void> {
  const { status, doc } = await call({ action: 'disable', change_token: changeToken });
  if (status !== 200) fail(status, doc);
}

/** Every phrase handed out and every change of mode in the last 30 days, newest first. */
export async function fetchReleaseHistory(): Promise<ReleaseEvent[]> {
  const { status, doc } = await call({ action: 'history' });
  if (status !== 200 || !Array.isArray(doc?.events)) fail(status, doc);
  return (doc.events as unknown[])
    .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object')
    .map((e) => ({ at: String(e.at ?? ''), action: String(e.action ?? ''), client: String(e.client ?? ''), result: String(e.result ?? '') }));
}
