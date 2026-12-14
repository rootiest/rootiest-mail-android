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
  /** The member's S/MIME keys under the same phrase (rootiest-wks docs/key-backup.md, "S/MIME keys"). */
  smime: SmimeBackupEntry[];
}

export interface SmimeBackupEntry {
  certificate: string;
  chain: string[];
  /** PKCS #8, PBES2, under the recovery phrase. */
  encryptedKey: string;
}

function smimeEntries(value: unknown): SmimeBackupEntry[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object'
      && typeof (e as Record<string, unknown>).certificate === 'string' && typeof (e as Record<string, unknown>).encryptedKey === 'string')
    .map((e) => ({
      certificate: e.certificate as string,
      chain: Array.isArray(e.chain) ? e.chain.filter((c): c is string => typeof c === 'string') : [],
      encryptedKey: e.encryptedKey as string,
    }));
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
  return {
    backup: doc.backup as string,
    fingerprints: (doc.fingerprints as string[]) ?? [],
    updated: String(doc.updated ?? ''),
    managed: doc.managed === true,
    smime: smimeEntries(doc.smime),
  };
}

/**
 * Store (or replace) the member's backup on the server. The S/MIME keys
 * kept on the device (lib/crypto/smime-key-backup.ts) go with it, beside
 * those the server already has; with none kept, the server's stay as they are.
 */
export async function storeServerBackup(backup: string): Promise<{ fingerprints: string[]; updated: string }> {
  const body: Record<string, unknown> = { backup };
  let kept = false;
  const smime = await import('../lib/crypto/smime-key-backup').catch(() => null);
  try {
    kept = !!smime && (await smime.hasKeptEntries());
  } catch {
    // The kept entries can't be read: the file goes alone, the server's S/MIME part stays.
  }
  if (kept) body.smime = await smime!.backupEntries((await fetchServerBackup())?.smime ?? []);
  const { status, doc } = await call('PUT', body);
  if (status !== 200) fail(status, doc);
  return { fingerprints: (doc?.fingerprints as string[]) ?? [], updated: String(doc?.updated ?? '') };
}

/**
 * New S/MIME entries were kept on the device: put them in the server copy,
 * when the member keeps one. False when there is none or it couldn't be done.
 */
export async function refreshSmimeInBackup(): Promise<boolean> {
  try {
    const smime = await import('../lib/crypto/smime-key-backup');
    if (!serverBackupAvailable() || !(await smime.hasKeptEntries())) return false;
    const current = await fetchServerBackup();
    if (!current) return false;
    const { status } = await call('PUT', { backup: current.backup, smime: await smime.backupEntries(current.smime) });
    return status === 200;
  } catch {
    return false;
  }
}

/** Delete the member's backup from the server (fine when there is none). */
export async function deleteServerBackup(): Promise<void> {
  const { status, doc } = await call('DELETE');
  if (status !== 204 && status !== 200 && status !== 404) fail(status, doc);
}
