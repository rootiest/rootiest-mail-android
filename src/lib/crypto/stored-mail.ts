// "Also encrypt my stored mail" (rootiest/rootiest-wks#12): Stalwart's
// encryption at rest with the member's own key. Turning it on uploads the
// member's public key (`x:PublicKey`) and selects it in the account settings
// (`x:AccountSettings.encryptionAtRest`, `Enabled` with `headerProtection:
// noConfidentiality`, so subjects and addresses stay readable); turning it
// off sets `Disabled`, and what was stored meanwhile stays encrypted.
//
// Stalwart stores mail unencrypted, without a word, once the selected key
// has expired or is no longer the member's current one, so renewal and
// replacement put the current key in place of the server's copy
// (keepStoredMailKeyCurrent), and the settings say when the copy is behind.
// The webmail's Encryption plugin does the same (src/rootiest/stored-mail.ts).

import {
  createPublicKey,
  encryptionDialect,
  fetchCryptoInfo,
  fetchPublicKeys,
  isStalwartSupported,
  updateEncryptionAtRest,
  updatePublicKeyText,
  type CryptoInfo,
  type PublicKeyInfo,
} from '../../api/account-security';
import type { PgpKeyRecord } from '../../stores/crypto-keys-store';
import { currentRecoveryKey, recoveryKeys } from './keyring';
import { inspectKey } from './pgp';

/**
 * - `off`: mail is stored as it arrives.
 * - `on`: new mail is encrypted with the key asked about.
 * - `other`: on, with another key; left alone here.
 * - `outdated`: on, with an older copy of the member's key (a replaced key,
 *   or the key before its renewal); updating the server's copy fixes it.
 * - `expired`: on, but the key has expired, so new mail is stored
 *   unencrypted until the key is renewed.
 */
export type StoredMailState = 'off' | 'on' | 'other' | 'outdated' | 'expired';

export interface StoredMailStatus {
  state: StoredMailState;
  /** The selected `x:PublicKey`, when it is on. */
  publicKeyId: string | null;
}

/** What the state is worked out from: the member's keys as fingerprints and expiry. */
export interface MemberKeys {
  /** The current key, or null without one. */
  current: { fingerprint: string; expiration: string | null } | null;
  /** Every recovery key's fingerprint, current and replaced. */
  all: string[];
}

/** A fingerprint as bare lower-case hex, for comparing. */
export function normalizeFingerprint(fp: string): string {
  return fp.replace(/[^0-9a-f]/gi, '').toLowerCase();
}

const DAY = 24 * 60 * 60 * 1000;

/** Is `iso` in the past (no date: never expires)? */
function expired(iso: string | null | undefined, now: number): boolean {
  return !!iso && Date.parse(iso) <= now;
}

/**
 * The state of stored-mail encryption, from the account setting, the
 * account's public keys and the member's own keys. The server's copy is
 * behind when its fingerprint isn't the current key's, or when it expires
 * more than a day before the current key does (a renewal it missed).
 */
export function storedMailState(
  info: Pick<CryptoInfo, 'type' | 'publicKeyId'>,
  serverKeys: PublicKeyInfo[],
  member: MemberKeys,
  now = Date.now(),
): StoredMailStatus {
  if (info.type === 'Disabled') return { state: 'off', publicKeyId: null };
  const publicKeyId = info.publicKeyId;
  const selected = serverKeys.find((k) => k.id === publicKeyId);
  const fingerprints = (selected?.fingerprints ?? []).map(normalizeFingerprint);
  const mine = member.all.map(normalizeFingerprint);
  if (!selected || !fingerprints.some((fp) => mine.includes(fp))) return { state: 'other', publicKeyId };
  const current = member.current;
  const serverExpired = expired(selected.expiresAt, now) || !!selected.warnings?.includes('unusable');
  if (current && !expired(current.expiration, now)) {
    const sameKey = fingerprints.includes(normalizeFingerprint(current.fingerprint));
    const behind = !!selected.expiresAt && (!current.expiration || Date.parse(current.expiration) - Date.parse(selected.expiresAt) > DAY);
    if (!sameKey || behind || serverExpired) return { state: 'outdated', publicKeyId };
    return { state: 'on', publicKeyId };
  }
  // Renewed elsewhere: the copy on this phone has expired, the server's hasn't.
  if (current && !serverExpired && fingerprints.includes(normalizeFingerprint(current.fingerprint))) return { state: 'on', publicKeyId };
  return { state: serverExpired || !current ? 'expired' : 'outdated', publicKeyId };
}

/** The member's recovery keys, as storedMailState takes them. */
export function memberKeys(): MemberKeys {
  const current = currentRecoveryKey();
  return {
    current: current ? { fingerprint: current.fingerprint, expiration: current.expiration } : null,
    all: recoveryKeys().map((k) => k.fingerprint),
  };
}

/** What storedMailState takes for `record`: the recovery key with those it replaced, or an imported key by itself. */
function keysWith(record: PgpKeyRecord): MemberKeys {
  return record.recovery ? memberKeys() : onlyKey(record);
}

/** One key of the member's, as storedMailState takes them. */
export function onlyKey(record: Pick<PgpKeyRecord, 'fingerprint' | 'expiration'>): MemberKeys {
  return { current: { fingerprint: record.fingerprint, expiration: record.expiration }, all: [record.fingerprint] };
}

/**
 * The state for a member who may have imported keys besides the recovery
 * key: the first of `records` that stored mail is encrypted with, and the
 * state for it. No record when it is off or uses a key that isn't here.
 */
export async function readStoredMailAmong(records: PgpKeyRecord[]): Promise<{ state: StoredMailState; record?: PgpKeyRecord }> {
  const [info, serverKeys] = await Promise.all([fetchCryptoInfo(), fetchPublicKeys()]);
  if (info.type === 'Disabled') return { state: 'off' };
  for (const record of records) {
    const { state } = storedMailState(info, serverKeys, keysWith(record));
    if (state !== 'other') return { state, record };
  }
  return { state: 'other' };
}

/** Read the account's setting and keys, and work out the state for the recovery key. */
export async function readStoredMail(): Promise<StoredMailStatus & { info: CryptoInfo; serverKeys: PublicKeyInfo[] }> {
  const [info, serverKeys] = await Promise.all([fetchCryptoInfo(), fetchPublicKeys()]);
  return { ...storedMailState(info, serverKeys, memberKeys()), info, serverKeys };
}

/** When a key expires, as a number; never is the latest. */
const until = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : Infinity);

const KEY_DESCRIPTION = 'Rootiest Mail: encryption of stored mail';

/**
 * The server's copy of `record`: an existing `x:PublicKey` with its
 * fingerprint, brought up to date, or a new one. One that expires later than
 * the record stays as it is (the key was renewed elsewhere). Resolves with its id.
 */
async function uploadMemberKey(record: Pick<PgpKeyRecord, 'fingerprint' | 'expiration' | 'publicKeyArmored'>, serverKeys: PublicKeyInfo[]): Promise<string> {
  const fp = normalizeFingerprint(record.fingerprint);
  const existing = serverKeys.find((k) => (k.fingerprints ?? []).some((f) => normalizeFingerprint(f) === fp));
  if (existing) {
    if (until(existing.expiresAt) - until(record.expiration) > DAY) return existing.id;
    await updatePublicKeyText(existing.id, record.publicKeyArmored);
    return existing.id;
  }
  return createPublicKey({ description: KEY_DESCRIPTION, key: record.publicKeyArmored });
}

/** Key or certificate text without its line breaks and spacing, for comparing. */
const bareText = (text: string | undefined): string => (text ?? '').replace(/\s+/g, '');

/**
 * Add a key or certificate by hand (Public keys, Add). One the account
 * already has takes the new name and text where it is, because the server
 * limits how many keys an account holds. A PGP key is matched by its
 * fingerprint; its text stays when the one given expires sooner (the copy
 * from before a renewal). A certificate is matched by its text.
 */
export async function addPublicKey(input: { description: string; key: string }): Promise<string> {
  const [info, serverKeys] = await Promise.all([fetchCryptoInfo().catch(() => null), fetchPublicKeys()]);
  // Not a PGP key (a certificate), or one that can't be read here: the server decides.
  const pgp = await inspectKey(input.key).catch(() => null);
  const fp = pgp ? normalizeFingerprint(pgp.fingerprint) : null;
  const copies = serverKeys.filter((k) => bareText(k.key) === bareText(input.key)
    || (!!fp && (k.fingerprints ?? []).some((f) => normalizeFingerprint(f) === fp)));
  // With several copies, the one that encrypts stored mail.
  const existing = copies.find((k) => k.id === info?.publicKeyId) ?? copies[0];
  if (!existing) return createPublicKey(input);
  const older = !!pgp && until(existing.expiresAt) - until(pgp.expiration) > DAY;
  await updatePublicKeyText(existing.id, older && existing.key ? existing.key : input.key, input.description);
  return existing.id;
}

/**
 * The account setting that encrypts with `publicKeyId`, in the form the
 * server takes. If it is on already, its other options stay as they are.
 */
async function selectKey(info: CryptoInfo, serverKeys: PublicKeyInfo[], publicKeyId: string): Promise<void> {
  const dialect = encryptionDialect(info, serverKeys);
  const kept = info.type === 'Disabled' ? null : info;
  await updateEncryptionAtRest({
    // Stalwart 1.0.2+ has `Enabled`; before it a cipher, tried first only when the form is unknown.
    type: dialect === 'enabled' ? 'Enabled' : 'Aes256',
    publicKeyId,
    encryptOnAppend: kept?.encryptOnAppend ?? false,
    allowSpamTraining: kept?.allowSpamTraining ?? false,
    headerProtection: kept?.headerProtection ?? 'noConfidentiality',
    dialect,
  });
}

/** Turn it on with `record`, the member's current key unless another is given, or change to it. */
export async function encryptStoredMail(record: PgpKeyRecord | undefined = currentRecoveryKey()): Promise<void> {
  if (!record) throw new Error('Set up encryption first: there is no key to encrypt with');
  const [info, serverKeys] = await Promise.all([fetchCryptoInfo(), fetchPublicKeys()]);
  const id = await uploadMemberKey(record, serverKeys);
  await selectKey(info, serverKeys, id);
}

/** Turn it off. What was stored while it was on stays encrypted. */
export async function stopEncryptingStoredMail(): Promise<void> {
  await updateEncryptionAtRest({ type: 'Disabled' });
}

/**
 * After a renewal or a replacement: when stored mail is encrypted with a
 * copy of `record`, or of a key it replaced, that is behind it, put `record` in
 * its place. The selected key is updated where it is, so the account
 * setting stays as it is. Resolves with what happened: `updated`, or
 * `unchanged` (off, already current, or another key the member chose).
 */
export async function keepStoredMailKeyCurrent(record: PgpKeyRecord | undefined = currentRecoveryKey()): Promise<'updated' | 'unchanged'> {
  if (!record || record.revoked || !isStalwartSupported()) return 'unchanged';
  const [info, serverKeys] = await Promise.all([fetchCryptoInfo(), fetchPublicKeys()]);
  const status = storedMailState(info, serverKeys, keysWith(record));
  if ((status.state !== 'outdated' && status.state !== 'expired') || !status.publicKeyId) return 'unchanged';
  if (expired(record.expiration, Date.now())) return 'unchanged';
  await updatePublicKeyText(status.publicKeyId, record.publicKeyArmored);
  return 'updated';
}
