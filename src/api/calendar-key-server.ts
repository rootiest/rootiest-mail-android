// The member's calendar key on the key service (rootiest-wks docs/api.md,
// "The calendar key API"): one armored OpenPGP message, encrypted on the
// device to the member's own keys, which the service stores and hands back
// but cannot open. Every request is a POST to
// https://wks.rootiest.dev/api/v1/calendar-key with an `action`, sent with the
// RootiestID token the app already sends to Stalwart, as the key backup's
// (api/key-backup-server.ts). The webmail's Encryption plugin keeps the same
// key there (its src/rootiest/calendar-key-server.ts), so an event encrypted
// in one opens in the other.

import { jmapClient } from './jmap-client';
import { ROOTIEST_CALENDAR_KEY_URL } from '../lib/rootiest';
import { serverBackupAvailable } from './key-backup-server';

export interface ServerCalendarKey {
  /** The calendar key, as an armored OpenPGP message to the member's keys. */
  message: string;
  updated: string;
}

/** The service refused or failed; `code` is its error code or `http_<status>`. */
export class CalendarKeyServerError extends Error {
  constructor(public readonly status: number, public readonly code: string) {
    super(`Calendar key service: ${code}`);
    this.name = 'CalendarKeyServerError';
  }
}

/** Can this account keep a calendar key on the server? The same accounts as the key backup. */
export function calendarKeyServerAvailable(): boolean {
  return serverBackupAvailable();
}

type Doc = Record<string, unknown> | null;

async function call(body: Record<string, unknown>): Promise<{ status: number; doc: Doc }> {
  let res: Response;
  try {
    await jmapClient.ensureFreshToken();
    res = await fetch(ROOTIEST_CALENDAR_KEY_URL, {
      method: 'POST',
      headers: { Authorization: jmapClient.authHeader, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    // Nothing came back from the service (offline, no token).
    throw new CalendarKeyServerError(0, 'unreachable');
  }
  const text = await res.text();
  let doc: Doc = null;
  try {
    const parsed = text ? JSON.parse(text) : null;
    doc = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    doc = null;
  }
  return { status: res.status, doc };
}

function fail(status: number, doc: Doc): never {
  throw new CalendarKeyServerError(status, typeof doc?.error === 'string' ? doc.error : `http_${status}`);
}

/** The member's calendar key, or null when there is none. Only the service's own answer means none. */
export async function fetchCalendarKey(): Promise<ServerCalendarKey | null> {
  const { status, doc } = await call({ action: 'get' });
  if (status === 404 && doc?.error === 'not_found') return null;
  if (status !== 200 || typeof doc?.message !== 'string') fail(status, doc);
  return { message: doc.message as string, updated: String(doc.updated ?? '') };
}

/**
 * Store (or replace) the member's calendar key. With `ifAbsent`, only when
 * the member has none: null when the service already holds one (409
 * exists), and nothing changed.
 */
export async function storeCalendarKey(message: string, opts: { ifAbsent?: boolean } = {}): Promise<{ updated: string } | null> {
  const { status, doc } = await call(opts.ifAbsent ? { action: 'put', message, if_absent: true } : { action: 'put', message });
  if (opts.ifAbsent && status === 409 && doc?.error === 'exists') return null;
  if (status !== 200) fail(status, doc);
  return { updated: String(doc?.updated ?? '') };
}

/**
 * The member's "Encrypt calendar events" switch, kept beside the calendar
 * key so the webmail and the app share it. null: no client has set it yet.
 */
export async function fetchCalendarSettings(): Promise<{ encrypt: boolean | null }> {
  const { status, doc } = await call({ action: 'settings' });
  const encrypt = doc?.encrypt;
  if (status !== 200 || !(encrypt === null || typeof encrypt === 'boolean')) fail(status, doc);
  return { encrypt: encrypt as boolean | null };
}

/** Set the shared switch. */
export async function storeCalendarSettings(encrypt: boolean): Promise<void> {
  const { status, doc } = await call({ action: 'settings', encrypt });
  if (status !== 200) fail(status, doc);
}
