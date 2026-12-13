// The calendar key: what encrypted calendar events open with, kept as the
// webmail's Encryption plugin keeps it (rootiest-encryption-plugin
// src/rootiest/calendar-key.ts). It is the JSON `{ rawAes, rawHmac }` (a
// 256-bit AES-GCM key and an HMAC-SHA-256 key, base64), encrypted with
// OpenPGP to the member's own keys and stored on the key service
// (api/calendar-key-server.ts). Any device with the member's key opens it;
// the service can't.
//
// - Loading: the server's copy, opened with an unlocked key of the account.
//   No unlocked key it is for: MASTER_LOCKED, as the plugin says.
// - A first key is made only when an event is to be encrypted and the
//   server has none, and stored with `if_absent`: when another device stored
//   one meanwhile, that one is used. A server that can't be asked never
//   counts as "none".
// - Key changes (renewal, a replaced key): the message is encrypted again to
//   the current keys (keepCalendarKeyCurrent). Loading does the same when
//   it finds the message encrypted to other keys than the current ones.
//
// The plugin also moves keys over from the standalone calendar plugin's
// browser storage; the app never had those, so that part is left out.
// The member's keys and the server come in through CalendarKeyDeps, so the
// tests use stand-ins.

import type * as OpenPgp from 'openpgp';
import { loadOpenPgp } from '../openpgp-module';
import { base64ToBytes, bytesToBase64, importEventKey } from './event-crypto';

/** The calendar keys, raw and base64, as the plugin stores them. */
export interface CalendarKeyPayload {
  rawAes: string;
  rawHmac: string;
}

export type CalendarCryptoErrorCode =
  | 'MASTER_UNAVAILABLE'
  | 'MASTER_LOCKED'
  | 'NO_KEYS'
  | 'STORE_FAILED'
  | 'UNWRAP_FAILED'
  | 'SERVER_FAILED';

/** The plugin's error codes (src/calendar/crypto/getKey.ts), so the two read alike. */
export class CalendarCryptoError extends Error {
  constructor(public readonly code: CalendarCryptoErrorCode, message: string) {
    super(message);
    this.name = 'CalendarCryptoError';
  }
}

export interface StoredCalendarKey {
  message: string;
  updated: string;
}

export interface CalendarKeyDeps {
  /** The signed-in account: the server keeps its calendar key only. */
  currentAccount(): string | null;
  /** The armored public keys to encrypt the calendar key to: the member's own, current ones. */
  encryptTo(): Promise<string[]>;
  /** The member's private keys unlocked now. */
  unlockedKeys(): OpenPgp.PrivateKey[];
  /** The server's copy, or null when it has none. */
  fetch(): Promise<StoredCalendarKey | null>;
  /** Store (or replace) the server's copy. With `ifAbsent`, false when it already had one and nothing changed. */
  store(message: string, opts?: { ifAbsent?: boolean }): Promise<boolean>;
}

const AES_BYTES = 32;
/** What WebCrypto's generateKey makes for HMAC-SHA-256: one block, 64 bytes. */
const HMAC_BYTES = 64;

function decodes(value: unknown, min: number, max: number): boolean {
  if (typeof value !== 'string') return false;
  try {
    const n = base64ToBytes(value).length;
    return n >= min && n <= max;
  } catch {
    return false;
  }
}

/** Is `value` the calendar keys' JSON: a 256-bit AES key and an HMAC key? */
export function isCalendarKeyPayload(value: unknown): value is CalendarKeyPayload {
  const v = value as Partial<CalendarKeyPayload> | null;
  return !!v && decodes(v.rawAes, AES_BYTES, AES_BYTES) && decodes(v.rawHmac, 32, 128);
}

function payloadOf(value: unknown): CalendarKeyPayload {
  if (!isCalendarKeyPayload(value)) throw new CalendarCryptoError('UNWRAP_FAILED', 'The calendar keys are not readable.');
  return { rawAes: value.rawAes, rawHmac: value.rawHmac };
}

function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

/** New calendar keys, of the sizes WebCrypto's generateKey gives the plugin. */
export function newCalendarKeyPayload(): CalendarKeyPayload {
  return { rawAes: bytesToBase64(randomBytes(AES_BYTES)), rawHmac: bytesToBase64(randomBytes(HMAC_BYTES)) };
}

/** The key events are encrypted with, from the payload. (The HMAC key is kept in the payload only: nothing uses it.) */
export function importCalendarKey(payload: CalendarKeyPayload): Promise<CryptoKey> {
  return importEventKey(base64ToBytes(payload.rawAes));
}

/** The calendar keys as an armored OpenPGP message to `publicKeys`. */
export async function sealCalendarKey(payload: CalendarKeyPayload, publicKeys: string[]): Promise<string> {
  if (!publicKeys.length) throw new CalendarCryptoError('MASTER_UNAVAILABLE', 'There is no key of your own to keep the calendar key with.');
  const openpgp = await loadOpenPgp();
  const encryptionKeys = await Promise.all(publicKeys.map((armoredKey) => openpgp.readKey({ armoredKey })));
  const message = await openpgp.createMessage({ text: JSON.stringify({ rawAes: payload.rawAes, rawHmac: payload.rawHmac }) });
  return (await openpgp.encrypt({ message, encryptionKeys, format: 'armored' })) as string;
}

function keyIdsOf(message: OpenPgp.Message<string>): string[] {
  return message.getEncryptionKeyIDs().map((id) => id.toHex().toLowerCase());
}

async function readSealed(armoredMessage: string): Promise<OpenPgp.Message<string>> {
  const openpgp = await loadOpenPgp();
  try {
    return await openpgp.readMessage({ armoredMessage });
  } catch {
    throw new CalendarCryptoError('UNWRAP_FAILED', 'The calendar key from the server is not an OpenPGP message.');
  }
}

/**
 * Open the calendar keys with `keys` (unlocked private keys). None of them
 * is one the message is for: MASTER_LOCKED. One is, but the message doesn't
 * open or isn't the calendar keys: UNWRAP_FAILED.
 */
export async function openCalendarKey(armoredMessage: string, keys: OpenPgp.PrivateKey[]): Promise<CalendarKeyPayload> {
  const openpgp = await loadOpenPgp();
  const message = await readSealed(armoredMessage);
  const wanted = new Set(keyIdsOf(message));
  const matching = keys.filter((k) => k.getKeyIDs().some((id) => wanted.has(id.toHex().toLowerCase())));
  if (!matching.length) throw new CalendarCryptoError('MASTER_LOCKED', 'Unlock your key to open the calendar key.');
  let data: string;
  try {
    ({ data } = (await openpgp.decrypt({ message, decryptionKeys: matching, format: 'utf8' })) as { data: string });
  } catch {
    throw new CalendarCryptoError('UNWRAP_FAILED', 'The calendar key could not be opened with your key.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    parsed = null;
  }
  return payloadOf(parsed);
}

/** Is the message encrypted to exactly the encryption keys of `publicKeys`? */
export async function sealedForKeys(armoredMessage: string, publicKeys: string[]): Promise<boolean> {
  const openpgp = await loadOpenPgp();
  const sealed = new Set(keyIdsOf(await readSealed(armoredMessage)));
  const current = new Set<string>();
  for (const armoredKey of publicKeys) {
    try {
      const key = await openpgp.readKey({ armoredKey });
      current.add((await key.getEncryptionKey()).getKeyID().toHex().toLowerCase());
    } catch {
      // A key that can't encrypt now is not one the message should be for.
    }
  }
  return sealed.size === current.size && [...current].every((id) => sealed.has(id));
}

/** Can this public key encrypt now (not expired, not revoked)? */
export async function usableForEncryption(armoredKey: string): Promise<boolean> {
  try {
    const openpgp = await loadOpenPgp();
    const key = await openpgp.readKey({ armoredKey });
    if (await key.isRevoked()) return false;
    await key.getEncryptionKey();
    return true;
  } catch {
    return false;
  }
}

/** The member's own key, as calendarRecipients sees it. */
export interface OwnKeyRecord {
  publicKeyArmored: string;
  recovery?: boolean;
  revoked?: boolean;
}

/**
 * The keys the calendar key is encrypted to (the plugin's
 * calendarRecipients): the member's recovery keys that can encrypt now (the
 * ones in their backup, so every device has them), or, for a member without
 * one, every own key that can.
 */
export async function calendarRecipients(records: OwnKeyRecord[], usable: (armored: string) => Promise<boolean> = usableForEncryption): Promise<string[]> {
  const live: OwnKeyRecord[] = [];
  for (const record of records) {
    if (!record.publicKeyArmored || record.revoked) continue;
    if (await usable(record.publicKeyArmored)) live.push(record);
  }
  const recovery = records.some((r) => r.recovery);
  return (recovery ? live.filter((r) => r.recovery) : live).map((r) => r.publicKeyArmored);
}

function serverCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : err instanceof Error ? err.message : String(err);
}

async function fetchOrFail(deps: CalendarKeyDeps): Promise<StoredCalendarKey | null> {
  try {
    return await deps.fetch();
  } catch (err) {
    throw new CalendarCryptoError('SERVER_FAILED', `The calendar key could not be read from the server (${serverCode(err)}).`);
  }
}

async function storeOrFail(deps: CalendarKeyDeps, message: string, ifAbsent = false): Promise<boolean> {
  try {
    return await deps.store(message, ifAbsent ? { ifAbsent: true } : undefined);
  } catch (err) {
    throw new CalendarCryptoError('STORE_FAILED', `The calendar key could not be stored on the server (${serverCode(err)}).`);
  }
}

function onServerAccount(deps: CalendarKeyDeps, accountId: string): void {
  if (deps.currentAccount() !== accountId) {
    throw new CalendarCryptoError('MASTER_UNAVAILABLE', 'Calendar keys are kept for the signed-in account only.');
  }
}

async function resealIfStale(deps: CalendarKeyDeps, message: string, payload: CalendarKeyPayload): Promise<boolean> {
  const current = await deps.encryptTo();
  // No key to encrypt to (expired, say): keep it as it is rather than lose it.
  if (!current.length || (await sealedForKeys(message, current))) return false;
  await storeOrFail(deps, await sealCalendarKey(payload, current));
  return true;
}

// Another device stored its key between our read and our put: the server's
// copy is the one everybody uses.
async function openServerCopy(deps: CalendarKeyDeps): Promise<CalendarKeyPayload> {
  const stored = await fetchOrFail(deps);
  if (!stored) throw new CalendarCryptoError('STORE_FAILED', 'The server refused the new calendar key but holds none.');
  return openCalendarKey(stored.message, deps.unlockedKeys());
}

/**
 * The account's calendar keys: from the server, or (with `createIfMissing`)
 * new ones, stored first.
 */
export async function loadCalendarKeyPayload(deps: CalendarKeyDeps, accountId: string, opts: { createIfMissing?: boolean } = {}): Promise<CalendarKeyPayload> {
  onServerAccount(deps, accountId);
  const stored = await fetchOrFail(deps);
  if (stored) {
    const payload = await openCalendarKey(stored.message, deps.unlockedKeys());
    await resealIfStale(deps, stored.message, payload).catch(() => undefined);
    return payload;
  }
  if (!opts.createIfMissing) throw new CalendarCryptoError('NO_KEYS', 'No calendar keys exist for this account yet.');
  const payload = newCalendarKeyPayload();
  const sealed = await sealCalendarKey(payload, await deps.encryptTo());
  if (await storeOrFail(deps, sealed, true)) return payload;
  return openServerCopy(deps);
}

export type KeepCurrentOutcome = 'none' | 'unchanged' | 'updated' | 'locked';

/**
 * After the member's own keys changed: encrypt the server's calendar key to
 * the current keys, if there is one and it opens here. `locked` when no key
 * that opens it is unlocked.
 */
export async function keepCalendarKeyCurrent(deps: CalendarKeyDeps): Promise<KeepCurrentOutcome> {
  if (!deps.currentAccount()) return 'none';
  const stored = await fetchOrFail(deps);
  if (!stored) return 'none';
  const current = await deps.encryptTo();
  if (!current.length || (await sealedForKeys(stored.message, current))) return 'unchanged';
  let payload: CalendarKeyPayload;
  try {
    payload = await openCalendarKey(stored.message, deps.unlockedKeys());
  } catch (err) {
    if (err instanceof CalendarCryptoError && err.code === 'MASTER_LOCKED') return 'locked';
    throw err;
  }
  await storeOrFail(deps, await sealCalendarKey(payload, current));
  return 'updated';
}
