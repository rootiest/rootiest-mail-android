// The server copy of a member's key backup (rootiest-wks docs/api.md):
// GET, PUT and DELETE https://wks.rootiest.dev/api/v1/key-backup, with the
// RootiestID token the app already sends to Stalwart. The service checks the
// token with Stalwart, so it only works for an account on Rootiest's mail
// server signed in with a token. The backup is protected by the recovery
// phrase before it leaves the device; the service never sees the phrase.

import { jmapClient } from './jmap-client';
import { isRootiest, ROOTIEST_KEY_BACKUP_URL, ROOTIEST_SERVER_URL } from '../lib/rootiest';

export interface ServerBackup {
  backup: string;
  fingerprints: string[];
  updated: string;
  /** The key is managed (rootiest-wks #21): restore it with a RootiestID sign-in, not a typed phrase. */
  managed: boolean;
}

/** The service refused or failed; `code` is its error code (docs/api.md) or `http_<status>`. */
export class KeyBackupServerError extends Error {
  constructor(public readonly status: number, public readonly code: string) {
    super(`Key backup service: ${code}`);
    this.name = 'KeyBackupServerError';
  }
}

function sameServer(url: string | null): boolean {
  if (!url) return false;
  try {
    return new URL(url).host === new URL(ROOTIEST_SERVER_URL).host;
  } catch {
    return false;
  }
}

/** Can this account keep a backup on the server? (Rootiest build, Rootiest's mail server, a token sign-in.) */
export function serverBackupAvailable(): boolean {
  return isRootiest && sameServer(jmapClient.serverUrl) && jmapClient.usesBearerAuth;
}

async function call(method: 'GET' | 'PUT' | 'DELETE', body?: unknown): Promise<{ status: number; doc: Record<string, unknown> | null }> {
  await jmapClient.ensureFreshToken();
  const headers: Record<string, string> = { Authorization: jmapClient.authHeader, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(ROOTIEST_KEY_BACKUP_URL, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let doc: Record<string, unknown> | null = null;
  try {
    doc = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    doc = null;
  }
  return { status: res.status, doc };
}

function fail(status: number, doc: Record<string, unknown> | null): never {
  throw new KeyBackupServerError(status, typeof doc?.error === 'string' ? doc.error : `http_${status}`);
}

/** The member's backup on the server, or null when there is none. */
export async function fetchServerBackup(): Promise<ServerBackup | null> {
  const { status, doc } = await call('GET');
  if (status === 404) return null;
  if (status !== 200 || typeof doc?.backup !== 'string') fail(status, doc);
  return { backup: doc.backup as string, fingerprints: (doc.fingerprints as string[]) ?? [], updated: String(doc.updated ?? ''), managed: doc.managed === true };
}

/** Store (or replace) the member's backup on the server. */
export async function storeServerBackup(backup: string): Promise<{ fingerprints: string[]; updated: string }> {
  const { status, doc } = await call('PUT', { backup });
  if (status !== 200) fail(status, doc);
  return { fingerprints: (doc?.fingerprints as string[]) ?? [], updated: String(doc?.updated ?? '') };
}

/** Delete the member's backup from the server (fine when there is none). */
export async function deleteServerBackup(): Promise<void> {
  const { status, doc } = await call('DELETE');
  if (status !== 204 && status !== 200 && status !== 404) fail(status, doc);
}
