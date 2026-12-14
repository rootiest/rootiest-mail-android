// Encrypted calendar events, in the format of the webmail's Encryption plugin
// (rootiest-encryption-plugin src/calendar/: util.ts, crypto/encrypt.ts and
// the hooks onCreatingEvent.ts, onUpdatingEvent.ts, onFetchingEvents.ts;
// upstream paulhenry46/calendar-plugin). Both clients read each other's
// events, so everything here keeps that format exactly:
//
// - The event's details (SENSITIVE_FIELDS, in that order, absent ones as
//   null) are JSON, encrypted with AES-256-GCM under the calendar key: a
//   12-byte random IV, then the ciphertext and its tag, as one base64 string
//   in `description`.
// - The server gets neutral values in their place (PUBLIC_PLACEHOLDER): the
//   title "Encrypted", `keywords: { encrypted: true }`, a start on the first
//   day of the event's month at midnight (publicStart), one hour, no zone.
// - An event with a reminder keeps its title and times readable
//   (CLEAR_WHEN_ALERTS), because the server sends the reminder; its details
//   are still encrypted in `description`.
//
// Nothing here touches the app's stores: lib/crypto/calendar/calendar-
// encryption.ts decides when to encrypt and where the key comes from.

import type { CalendarEvent } from '../../../api/types';

type AnyEvent = Partial<CalendarEvent> & Record<string, unknown>;

/** Fields moved into the encrypted payload (stored in `description`), in the plugin's order. */
export const SENSITIVE_FIELDS = [
  'title',
  'description',
  'utcStart',
  'utcEnd',
  'start',
  'duration',
  'timeZone',
  'showWithoutTime',
  'keywords',
  'categories',
  'locale',
  'replyTo',
  'organizerCalendarAddress',
  'participants',
  'locations',
  'virtualLocations',
  'links',
  'relatedTo',
] as const;

export type SensitiveField = (typeof SENSITIVE_FIELDS)[number];

/** Neutral values sent to the server in place of the real ones; `start` comes from publicStart(). */
export const PUBLIC_PLACEHOLDER = {
  title: 'Encrypted',
  utcStart: null,
  utcEnd: null,
  duration: 'PT1H',
  timeZone: null,
  showWithoutTime: false,
  keywords: { encrypted: true },
  categories: null,
  locale: null,
  replyTo: null,
  organizerCalendarAddress: null,
  participants: null,
  locations: null,
  virtualLocations: null,
  links: null,
  relatedTo: null,
} as const;

/** The placeholder fields left out when the event has reminders: the server needs the real title and times. */
export const CLEAR_WHEN_ALERTS = ['title', 'utcStart', 'utcEnd', 'duration', 'timeZone', 'showWithoutTime'] as const;

/**
 * The start the server sees: the first day of the event's month, as a
 * LocalDateTime. Read from the string, not through Date, so no time zone
 * moves it into another month.
 */
export function publicStart(start: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})/.exec(start ?? '');
  return m ? `${m[1]}-${m[2]}-01T00:00:00` : '1970-01-01T00:00:00';
}

/** The payload: every sensitive field, absent ones as null. */
export function pickSensitive(event: AnyEvent): Record<SensitiveField, unknown> {
  const out = {} as Record<SensitiveField, unknown>;
  for (const f of SENSITIVE_FIELDS) out[f] = event[f] ?? null;
  return out;
}

/** Is this an event the plugin (or this app) encrypted? */
export function isEncryptedEvent(event: AnyEvent): boolean {
  const keywords = event.keywords as Record<string, unknown> | null | undefined;
  return event.title === 'Encrypted' || keywords?.encrypted === true;
}

/** True when the event has at least one reminder of its own. */
export function hasAlerts(event: AnyEvent): boolean {
  return !!event.alerts && Object.keys(event.alerts).length > 0;
}

/** The placeholders to send: all of them, or all but the ones kept readable for reminders. */
export function placeholderFor(keepClear: boolean): Record<string, unknown> {
  const placeholder: Record<string, unknown> = { ...PUBLIC_PLACEHOLDER, keywords: { encrypted: true } };
  if (keepClear) for (const f of CLEAR_WHEN_ALERTS) delete placeholder[f];
  return placeholder;
}

// ── AES-GCM, as crypto/encrypt.ts ──

function subtle(): SubtleCrypto {
  const s = (globalThis as { crypto?: Crypto }).crypto?.subtle;
  if (!s) throw new Error('WebCrypto is not available');
  return s;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** The AES-256-GCM key events are encrypted with, from its raw bytes. */
export function importEventKey(raw: Uint8Array): Promise<CryptoKey> {
  return subtle().importKey('raw', raw as BufferSource, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function encryptString(text: string, key: CryptoKey): Promise<string> {
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const encrypted = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text) as BufferSource));
  const combined = new Uint8Array(iv.length + encrypted.length);
  combined.set(iv, 0);
  combined.set(encrypted, iv.length);
  return bytesToBase64(combined);
}

export async function decryptString(encryptedBase64: string, key: CryptoKey): Promise<string> {
  const combined = base64ToBytes(encryptedBase64);
  const iv = combined.slice(0, 12);
  const data = combined.slice(12);
  const decrypted = await subtle().decrypt({ name: 'AES-GCM', iv }, key, data as BufferSource);
  return new TextDecoder().decode(decrypted);
}

// ── events ──

/**
 * The event as the server gets it (onCreatingEvent's encryptCalendarEvent):
 * the payload from the untouched event, then the placeholders. With
 * `keepClear` (reminders) the title and times stay as they are; otherwise
 * the start is the month's first day.
 */
export async function encryptCalendarEvent<T extends AnyEvent>(
  event: T,
  key: CryptoKey,
  options: { keepClear?: boolean } = {},
): Promise<T> {
  const description = await encryptString(JSON.stringify(pickSensitive(event)), key);
  if (options.keepClear) return { ...event, ...placeholderFor(true), description };
  return { ...event, ...placeholderFor(false), start: publicStart(event.start as string | undefined), description };
}

/** A `keywords` value as the app keeps it: the webmail has written them as a list of names. */
function keywordsOf(value: unknown): unknown {
  if (Array.isArray(value)) {
    const out: Record<string, boolean> = {};
    for (const k of value) if (typeof k === 'string') out[k] = true;
    return Object.keys(out).length ? out : null;
  }
  return value;
}

/**
 * The event with its details back (onFetchingEvents' decryptCalendarEvent).
 * Only the sensitive fields come from the payload, so it can never change
 * the event's id, calendars or account. Throws when it doesn't decrypt.
 */
export async function decryptCalendarEvent<T extends AnyEvent>(event: T, key: CryptoKey): Promise<T> {
  const payload = JSON.parse(await decryptString(String(event.description ?? ''), key)) as Record<string, unknown>;
  if (!payload || typeof payload !== 'object') throw new Error('The event payload is not an object');
  const restored: Record<string, unknown> = {};
  for (const field of SENSITIVE_FIELDS) {
    if (field in payload) restored[field] = field === 'keywords' ? keywordsOf(payload[field]) : payload[field];
  }
  const emptyDescription = !payload.description || (typeof payload.description === 'string' && payload.description.trim() === '');
  const base: AnyEvent = { ...event };
  // Without a description the encrypted text would otherwise show in its place.
  if (emptyDescription) base.description = '';
  return { ...base, ...restored } as T;
}

/** The fields an update's patch may set through a JMAP patch path (`participants/x/...`). */
function topField(key: string): string {
  return key.split('/', 1)[0];
}

/** Does the patch change anything the encryption covers (or the reminders, or the repetition)? */
export function updateTouchesEncryption(patch: Record<string, unknown>): boolean {
  if ('alerts' in patch) return true;
  if (Array.isArray(patch.recurrenceRules) && patch.recurrenceRules.length > 0) return true;
  return Object.keys(patch).some((k) => (SENSITIVE_FIELDS as readonly string[]).includes(topField(k)));
}

const TIMING_FIELDS = ['start', 'duration', 'timeZone', 'showWithoutTime'];

/**
 * The event after `patch`, from its decrypted copy: what the payload is made
 * from (onUpdatingEvent's `merged`). A change of times drops the server's
 * utcStart and utcEnd of the old ones, so the payload carries none that
 * disagree with its start.
 */
export function mergeForUpdate(existing: AnyEvent, patch: Record<string, unknown>): AnyEvent {
  const plain: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) if (!k.includes('/')) plain[k] = v;
  const merged: AnyEvent = { ...existing, ...plain };
  if (TIMING_FIELDS.some((f) => f in plain) && !('utcStart' in plain)) {
    merged.utcStart = null as unknown as string;
    merged.utcEnd = null as unknown as string;
  }
  return merged;
}

/**
 * The patch the server gets for an update (the end of onUpdatingEvent): the
 * patch without its sensitive fields, the placeholders, the new payload in
 * `description`, and the start: the real one when the event has reminders
 * (`keepClear`, with its title and times), else the month's first day. The
 * server works out utcStart and utcEnd itself.
 */
export async function encryptUpdate(
  patch: Record<string, unknown>,
  merged: AnyEvent,
  key: CryptoKey,
  keepClear: boolean,
): Promise<Record<string, unknown>> {
  const description = await encryptString(JSON.stringify(pickSensitive(merged)), key);
  const updated: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (!(SENSITIVE_FIELDS as readonly string[]).includes(topField(k))) updated[k] = v;
  }
  Object.assign(updated, placeholderFor(keepClear));
  if (keepClear) {
    for (const f of CLEAR_WHEN_ALERTS) updated[f] = merged[f];
    Object.assign(updated, { start: merged.start, description });
  } else {
    Object.assign(updated, { start: publicStart(merged.start as string | undefined), description });
  }
  delete updated.utcStart;
  delete updated.utcEnd;
  return updated;
}

/** The repetition fields taken off an event that is saved as separate copies (expand.ts stripRecurrence). */
export function stripRecurrence<T extends AnyEvent>(event: T): T {
  return { ...event, recurrenceRules: null, recurrenceOverrides: null, excludedRecurrenceRules: null };
}
