// Key management for PGP and S/MIME (#58): import, export, delete, unlock
// for the session, and recipient lookup. Ports the key handling of the
// webmail plugins (repos/plugins/bulwark-gpg/src/index.js SettingsSection,
// repos/plugins/smime/src/ui.js + pkcs12.js) onto SecureStore.
//
// Unlocked keys stay in memory for the app session only (the plugins keep
// them until reload/logout). A passphrase is kept on the device only when the
// user chooses so (Settings > Encryption > Unlock your keys): behind a
// fingerprint or face, or with the device, as the private key itself is.

import type * as OpenPgp from 'openpgp';
import {
  useCryptoKeysStore, upsertRecord, keysForEmail, isChosenCertificate, isRecordCurrent,
  type CryptoKeyRecord, type PgpKeyRecord, type RootiestCertificateMeta, type SmimeCertRecord,
} from '../../stores/crypto-keys-store';
import { setSecret, getSecret, deleteSecret, setBiometricSecret, getBiometricSecret, deleteBiometricSecret } from './secret-store';
import { inspectKey, keyNamesOnly, unlockPrivateKey, privateKeyNeedsPassphrase, PgpWrongPassphraseError, type PgpKeyInfo } from './pgp';
import { base64Decode, base64Encode } from './mime';
import { createMemberKey, renewalDue, renewMemberKey } from './member-key';
import { protectForGnupg } from './gnupg-safe-protect';
import { buildBackup, isMarkedBackup, readBackup, KeyBackupFormatError, KeyBackupPhraseError } from './key-backup';
import { isValidPhrase, normalizePhrase } from './recovery-phrase';
import { currentKeyAccount, visibleKeys } from './key-account';

const pgpSecretId = (id: string) => `pgp.${id}`;
const smimeSecretId = (id: string) => `smime.${id}`;

type PassphraseOwner = Pick<CryptoKeyRecord, 'kind' | 'id'> & { rootiest?: RootiestCertificateMeta; account?: string };

/**
 * Where a key's passphrase is kept. The certificates of one Rootiest key (a
 * renewal, another choice of addresses) share it, and so do a member's
 * managed certificates (the managed phrase): a new certificate then unlocks
 * as the old one did, without asking for a fingerprint to keep it again.
 */
const passphraseId = (record: PassphraseOwner) => {
  if (record.kind === 'smime' && record.rootiest) {
    return record.rootiest.managed ? `pass.smime.managed.${record.account ?? ''}` : `pass.smime.key.${record.rootiest.keyId}`;
  }
  return `pass.${record.kind}.${record.id}`;
};

/** A Rootiest certificate whose key the service keeps under the managed phrase. */
export function isManagedCertificate(record: CryptoKeyRecord): record is SmimeCertRecord & { rootiest: RootiestCertificateMeta } {
  return record.kind === 'smime' && !!record.rootiest?.managed;
}

/**
 * How your own keys unlock: their passphrase typed once per session, a
 * passphrase kept behind a fingerprint or face, or one kept with the device
 * (readable whenever the device is unlocked, like the private key).
 */
export type KeyUnlockMode = 'passphrase' | 'biometric' | 'device';

// ── session (memory only) ────────────────────────────────────────────

const unlockedPgp = new Map<string, OpenPgp.PrivateKey>();
const unlockedSmime = new Map<string, { pkcs8: Uint8Array }>();
// Passphrases typed this session, so a change of unlock mode can keep them
// in the new place without asking again. Forgotten with the unlocked keys.
const sessionPassphrases = new Map<string, string>();
// Keys whose fingerprint check was cancelled: not asked again by itself
// this session (an Unlock tap still asks).
const declined = new Set<string>();
const savedUnlocks = new Map<string, Promise<boolean>>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const l of listeners) l();
}

/**
 * Tell the reader that what decides a message's verdict changed (trusted
 * S/MIME issuers or certificates), so open messages verify again.
 */
export function keysChanged(): void {
  notify();
}

/** Subscribe to lock/unlock changes (the reader re-tries a locked message). */
export function onUnlockChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function isUnlocked(record: CryptoKeyRecord): boolean {
  return record.kind === 'pgp' ? unlockedPgp.has(record.id) : unlockedSmime.has(record.id);
}

/** Forget every unlocked key (Settings > Encryption > Lock). */
export function lockAll(): void {
  unlockedPgp.clear();
  unlockedSmime.clear();
  sessionPassphrases.clear();
  notify();
}

/**
 * Forget one unlocked key (its Lock button in Settings > Encryption). The
 * passphrase typed this session goes too, unless another key that is still
 * unlocked shares it (the member's keys under one recovery phrase).
 */
export function lockKey(record: CryptoKeyRecord): void {
  if (record.kind === 'pgp') unlockedPgp.delete(record.id);
  else unlockedSmime.delete(record.id);
  const id = passphraseId(record);
  const shared = ownKeys().some((k) => k.id !== record.id && passphraseId(k) === id && isUnlocked(k));
  if (!shared) sessionPassphrases.delete(id);
  notify();
}

/** The unlocked private keys the active account may use (another account's recovery key stays out). */
export function unlockedPgpKeys(): OpenPgp.PrivateKey[] {
  const visible = new Set(records().filter((k) => k.kind === 'pgp').map((k) => k.id));
  return [...unlockedPgp.entries()].filter(([id]) => visible.has(id)).map(([, key]) => key);
}

export function unlockedPgpKey(id: string): OpenPgp.PrivateKey | undefined {
  return unlockedPgp.get(id);
}

export function unlockedSmimeKey(id: string): { pkcs8: Uint8Array } | undefined {
  return unlockedSmime.get(id);
}

/** The keys the active account sees (lib/crypto/key-account.ts): everything here reads through this. */
function records(): CryptoKeyRecord[] {
  return visibleKeys(useCryptoKeysStore.getState().keys);
}

/** Save a record into the whole list (another account's keys stay); a new recovery key belongs to the active account. */
function upsert(record: CryptoKeyRecord): void {
  const account = currentKeyAccount();
  const tagged = record.kind === 'pgp' && record.recovery && !record.account && account ? { ...record, account } : record;
  useCryptoKeysStore.setState({ keys: upsertRecord(useCryptoKeysStore.getState().keys, tagged) });
}

/** Does this private key need a passphrase to unlock? (A key without one unlocks silently.) */
export async function needsPassphrase(record: CryptoKeyRecord): Promise<boolean> {
  if (isUnlocked(record)) return false;
  if (record.kind === 'smime') return true;
  const armored = await getSecret(pgpSecretId(record.id));
  if (!armored) throw new Error('The private key is missing from the secure storage');
  return privateKeyNeedsPassphrase(armored);
}

/** Unlock a private key for this session. Throws on a wrong passphrase. */
export async function unlock(record: CryptoKeyRecord, typed: string): Promise<void> {
  // A recovery key's passphrase is the recovery phrase: case and spacing don't matter.
  const passphrase = record.kind === 'pgp' && record.recovery ? normalizePhrase(typed) : typed;
  if (record.kind === 'pgp') {
    const armored = await getSecret(pgpSecretId(record.id));
    if (!armored) throw new Error('The private key is missing from the secure storage');
    unlockedPgp.set(record.id, await unlockPrivateKey(armored, passphrase));
  } else {
    unlockedSmime.set(record.id, { pkcs8: await openSmimeKey(record, passphrase) });
  }
  if (passphrase) sessionPassphrases.set(passphraseId(record), passphrase);
  declined.delete(passphraseId(record));
  // The same passphrase opens the member's other Rootiest certificates, and the managed phrase their managed ones.
  if (record.kind === 'smime' && record.rootiest) await unlockRootiestSiblings(record, passphrase);
  if (record.kind === 'pgp' && record.managed && passphrase) await unlockManagedCertificates(passphrase);
  notify();
}

/** The PKCS#8 of an S/MIME key: its .p12 opened with its password, or a managed key opened with the managed phrase. */
async function openSmimeKey(record: CryptoKeyRecord, passphrase: string): Promise<Uint8Array> {
  const secret = await getSecret(smimeSecretId(record.id));
  if (!secret) throw new Error('The private key is missing from the secure storage');
  const { isEncryptedKeyPem, openEncryptedKey } = await import('./smime/encrypted-key');
  if (isEncryptedKeyPem(secret)) {
    // The twelve words, however they were typed or kept.
    const tidy = normalizePhrase(passphrase);
    try {
      return await openEncryptedKey(secret, passphrase);
    } catch (err) {
      if (tidy === passphrase) throw err;
      return openEncryptedKey(secret, tidy);
    }
  }
  const { openPkcs12 } = await import('./smime/pkcs12');
  const opened = (await openPkcs12(base64Decode(secret), passphrase)).find((o) => o.info.fingerprint === record.id);
  if (!opened) throw new Error('The certificate file has no private key for this certificate. Delete it and import the file again.');
  return opened.pkcs8;
}

/** The member's Rootiest certificates on this device (the active account's). */
function rootiestCertificates(): Array<SmimeCertRecord & { rootiest: RootiestCertificateMeta }> {
  return records().filter((k): k is SmimeCertRecord & { rootiest: RootiestCertificateMeta } => k.kind === 'smime' && !!k.rootiest && k.hasPrivate);
}

/** After `record` unlocked: its key's other certificates, and the other managed ones the phrase opens. */
async function unlockRootiestSiblings(record: SmimeCertRecord, passphrase: string): Promise<void> {
  const opened = unlockedSmime.get(record.id);
  if (!opened || !record.rootiest) return;
  for (const other of rootiestCertificates()) {
    if (other.id === record.id || unlockedSmime.has(other.id)) continue;
    if (!record.rootiest.managed && !other.rootiest.managed && other.rootiest.keyId === record.rootiest.keyId) {
      unlockedSmime.set(other.id, { pkcs8: opened.pkcs8.slice() });
    } else if (record.rootiest.managed && other.rootiest.managed && passphrase) {
      try {
        unlockedSmime.set(other.id, { pkcs8: await openSmimeKey(other, passphrase) });
      } catch {
        // not under this phrase
      }
    }
  }
}

/** Open the managed certificates `phrase` (the managed phrase) opens. Resolves with how many are unlocked. */
async function unlockManagedCertificates(phrase: string): Promise<number> {
  let open = 0;
  for (const record of rootiestCertificates().filter(isManagedCertificate)) {
    if (unlockedSmime.has(record.id)) { open++; continue; }
    try {
      unlockedSmime.set(record.id, { pkcs8: await openSmimeKey(record, phrase) });
      sessionPassphrases.set(passphraseId(record), phrase);
      open++;
    } catch {
      // not under this phrase
    }
  }
  return open;
}

/** The managed phrase, when a managed key was unlocked with it this session. */
function managedPhraseThisSession(): string | null {
  for (const record of records()) {
    const managed = (record.kind === 'pgp' && record.managed && record.hasPrivate) || isManagedCertificate(record);
    const phrase = managed ? sessionPassphrases.get(passphraseId(record)) : undefined;
    if (phrase) return phrase;
  }
  return null;
}

/** Unlock a key without a passphrase when it has none. Returns whether it is unlocked now. */
export async function unlockIfUnprotected(record: CryptoKeyRecord): Promise<boolean> {
  if (isUnlocked(record)) return true;
  if (record.kind !== 'pgp') return false;
  if (await needsPassphrase(record)) return false;
  await unlock(record, '');
  return true;
}

// ── saved passphrases ────────────────────────────────────────────────

async function readSaved(record: CryptoKeyRecord, mode: KeyUnlockMode, prompt?: string): Promise<string | null> {
  if (mode === 'device') return getSecret(passphraseId(record));
  if (mode === 'biometric') return getBiometricSecret(passphraseId(record), prompt);
  return null;
}

/** Drop the passphrase saved for a key, wherever it is. */
export async function forgetPassphrase(record: Pick<CryptoKeyRecord, 'kind' | 'id'>): Promise<void> {
  await deleteSecret(passphraseId(record));
  await deleteBiometricSecret(passphraseId(record));
}

/**
 * Keep a key's passphrase for the next sessions in the way `mode` says
 * (nothing for 'passphrase'). The biometric way asks for a fingerprint or
 * face now; resolves false when that is cancelled or fails.
 */
export async function rememberPassphrase(record: CryptoKeyRecord, passphrase: string, mode: KeyUnlockMode, prompt?: string): Promise<boolean> {
  if (mode === 'passphrase' || !passphrase) return false;
  try {
    await forgetPassphrase(record);
    if (mode === 'device') await setSecret(passphraseId(record), passphrase);
    else await setBiometricSecret(passphraseId(record), passphrase, prompt);
    return true;
  } catch (err) {
    console.warn('[keyring] could not keep the passphrase', err);
    return false;
  }
}

/**
 * Unlock a key without typing: at once when it has no passphrase, else with
 * the passphrase saved in the way `mode` says (the biometric way asks for a
 * fingerprint or face). Resolves whether the key is unlocked. With `auto`
 * (nobody tapped Unlock), a key whose check was cancelled this session is
 * left alone. A saved passphrase that no longer fits is dropped.
 */
export async function unlockWithSaved(
  record: CryptoKeyRecord,
  mode: KeyUnlockMode,
  opts: { auto?: boolean; prompt?: string } = {},
): Promise<boolean> {
  if (isUnlocked(record)) return true;
  const id = passphraseId(record);
  const running = savedUnlocks.get(id);
  if (running) return running;
  const attempt = (async () => {
    if (record.kind === 'pgp' && !(await needsPassphrase(record))) {
      await unlock(record, '');
      return true;
    }
    // A managed certificate opens with the managed phrase a managed key was unlocked with this session.
    const sessionPhrase = isManagedCertificate(record) ? managedPhraseThisSession() : null;
    if (sessionPhrase) {
      try {
        await unlock(record, sessionPhrase);
        return true;
      } catch {
        // not under this phrase: on as usual
      }
    }
    if (mode === 'passphrase' || (opts.auto && declined.has(id))) return false;
    let passphrase: string | null;
    try {
      passphrase = await readSaved(record, mode, opts.prompt);
    } catch {
      // the fingerprint or face check was cancelled or failed
      declined.add(id);
      return false;
    }
    if (passphrase == null && isManagedCertificate(record)) {
      // Kept with the member's managed OpenPGP key: unlocking that opens the certificates too.
      const managedKey = recoveryKeys().find((k) => k.managed && !k.revoked);
      if (managedKey && !isUnlocked(managedKey) && (await unlockWithSaved(managedKey, mode, opts))) return isUnlocked(record);
      return false;
    }
    if (passphrase == null) return false;
    try {
      await unlock(record, passphrase);
      return true;
    } catch {
      // changed since it was saved
      await forgetPassphrase(record);
      return false;
    }
  })().finally(() => savedUnlocks.delete(id));
  savedUnlocks.set(id, attempt);
  return attempt;
}

/**
 * Move the saved passphrases of your keys from one unlock mode to another:
 * each is taken from this session or read where it was (which may ask for a
 * fingerprint), dropped there, and kept the new way. Keys whose passphrase
 * can't be had are asked for again on their next unlock.
 */
export async function changeUnlockMode(from: KeyUnlockMode, to: KeyUnlockMode, prompt?: string): Promise<void> {
  const moved = new Set<string>();
  for (const record of ownKeys()) {
    // Certificates of one key share their passphrase: moved once.
    if (moved.has(passphraseId(record))) continue;
    moved.add(passphraseId(record));
    let passphrase = sessionPassphrases.get(passphraseId(record)) ?? null;
    if (passphrase == null && from !== 'passphrase' && to !== 'passphrase') {
      passphrase = await readSaved(record, from, prompt).catch(() => null);
    }
    await forgetPassphrase(record);
    if (passphrase && to !== 'passphrase') await rememberPassphrase(record, passphrase, to, prompt);
  }
}

// ── import / export / delete ─────────────────────────────────────────

function pgpRecord(info: PgpKeyInfo, hasPrivate: boolean, source: PgpKeyRecord['source']): PgpKeyRecord {
  const emails = [...new Set(info.userIDs.map((u) => u.email).filter((e) => e.includes('@')))];
  return {
    kind: 'pgp',
    id: info.fingerprint.toLowerCase(),
    fingerprint: info.fingerprint.toLowerCase(),
    keyID: info.keyID.toLowerCase(),
    emails,
    userIDs: info.userIDs.map((u) => u.raw),
    created: info.created,
    expiration: info.expiration,
    algorithm: info.algorithm,
    publicKeyArmored: info.publicKeyArmored,
    hasPrivate,
    source,
    addedAt: new Date().toISOString(),
  };
}

/**
 * Import an armored PGP key. A private key is checked against its
 * passphrase (when it has one) before it is stored, so a typo doesn't leave
 * a key nobody can unlock; it is stored as given, still protected.
 */
export async function importPgpKey(armored: string, passphrase?: string, source: PgpKeyRecord['source'] = 'import'): Promise<PgpKeyRecord> {
  const text = armored.trim();
  const info = await inspectKey(text);
  if (info.isPrivate) {
    const key = await unlockPrivateKey(text, passphrase ?? '');
    await setSecret(pgpSecretId(info.fingerprint.toLowerCase()), text);
    unlockedPgp.set(info.fingerprint.toLowerCase(), key);
    if (passphrase) sessionPassphrases.set(passphraseId({ kind: 'pgp', id: info.fingerprint.toLowerCase() }), passphrase);
    notify();
  }
  const record = pgpRecord(info, info.isPrivate, source);
  upsert(record);
  return record;
}

function smimeRecord(
  info: import('./smime/certificate').CertificateInfo,
  certificate: Uint8Array,
  chain: Uint8Array[],
  hasPrivate: boolean,
  source: SmimeCertRecord['source'],
): SmimeCertRecord {
  return {
    kind: 'smime',
    id: info.fingerprint,
    fingerprint: info.fingerprint,
    emails: info.emailAddresses,
    subject: info.subject,
    issuer: info.issuer,
    serialNumber: info.serialNumber,
    notBefore: info.notBefore,
    notAfter: info.notAfter,
    algorithm: info.algorithm,
    certificate: base64Encode(certificate, 1 << 30),
    chain: chain.map((c) => base64Encode(c, 1 << 30)),
    canSign: info.capabilities.canSign,
    canEncrypt: info.capabilities.canEncrypt,
    hasPrivate,
    source,
    addedAt: new Date().toISOString(),
  };
}

/**
 * Import your own S/MIME keys from a .p12/.pfx, which may hold several; they
 * stay unlocked for this session. `rootiest` marks a Rootiest certificate's
 * .p12, made on the device (lib/crypto/rootiest-certificate.ts); it belongs
 * to the active account.
 */
export async function importPkcs12File(p12: Uint8Array, password: string, opts: { rootiest?: RootiestCertificateMeta } = {}): Promise<SmimeCertRecord[]> {
  const { openPkcs12 } = await import('./smime/pkcs12');
  const imported: SmimeCertRecord[] = [];
  for (const opened of await openPkcs12(p12, password)) {
    const record: SmimeCertRecord = {
      ...smimeRecord(opened.info, opened.certificate, opened.chain, true, 'import'),
      ...(opts.rootiest ? { rootiest: opts.rootiest, account: currentKeyAccount() ?? undefined } : {}),
    };
    await setSecret(smimeSecretId(record.id), base64Encode(p12, 1 << 30));
    unlockedSmime.set(record.id, { pkcs8: opened.pkcs8 });
    if (password) sessionPassphrases.set(passphraseId(record), password);
    upsert(record);
    imported.push(record);
  }
  notify();
  return imported;
}

/** Import someone's certificate (PEM or DER). */
export async function importCertificate(bytes: Uint8Array, source: SmimeCertRecord['source'] = 'import'): Promise<SmimeCertRecord> {
  const { certificateDerFromFile, describeCertificate } = await import('./smime/certificate');
  const der = certificateDerFromFile(bytes);
  const info = await describeCertificate(der);
  const record = smimeRecord(info, der, [], false, source);
  upsert(record);
  // Open messages verify again: a certificate imported by hand is trusted as
  // its signer's (smime-trusted.ts).
  notify();
  return record;
}

// ── Rootiest certificates (lib/crypto/rootiest-certificate.ts) ─────────

/**
 * Keep a managed member's Rootiest certificate: `encryptedKey` is its key as
 * the service handed it out, PKCS #8 under the managed phrase, stored as it
 * came. It is unlocked at once when a managed key was unlocked with the
 * phrase this session; otherwise on the next unlock (a sign-in, or the
 * phrase kept as "Unlock your keys" says).
 */
export async function storeManagedCertificate(
  certificate: Uint8Array,
  chain: Uint8Array[],
  encryptedKey: string,
  meta: RootiestCertificateMeta,
): Promise<SmimeCertRecord> {
  const { describeCertificate } = await import('./smime/certificate');
  const record: SmimeCertRecord = {
    ...smimeRecord(await describeCertificate(certificate), certificate, chain, true, 'import'),
    rootiest: { ...meta, managed: true },
    account: currentKeyAccount() ?? undefined,
  };
  await setSecret(smimeSecretId(record.id), encryptedKey);
  upsert(record);
  const phrase = managedPhraseThisSession();
  if (phrase) {
    try {
      unlockedSmime.set(record.id, { pkcs8: await openSmimeKey(record, phrase) });
      sessionPassphrases.set(passphraseId(record), phrase);
    } catch {
      // opens on the next unlock
    }
  }
  notify();
  return record;
}

/**
 * Keep a new certificate for the key of `current`, a Rootiest certificate
 * of the member's own key: a .p12 under the same passphrase, imported as
 * any. `current` must be unlocked this session (its passphrase is known
 * then); throws an error with code 'locked' otherwise. The old certificate
 * stays, so mail encrypted to it still opens.
 */
export async function storeRenewedCertificate(
  current: SmimeCertRecord,
  certificate: Uint8Array,
  chain: Uint8Array[],
  meta: RootiestCertificateMeta,
): Promise<SmimeCertRecord> {
  const opened = unlockedSmime.get(current.id);
  const passphrase = sessionPassphrases.get(passphraseId(current));
  if (!opened || !passphrase) throw Object.assign(new Error('The key is locked'), { code: 'locked' });
  const { buildPkcs12 } = await import('./smime/pkcs12');
  const p12 = await buildPkcs12(opened.pkcs8, certificate, chain, passphrase);
  const [record] = await importPkcs12File(p12, passphrase, { rootiest: meta });
  return record;
}

/** Delete a key; its private part goes from SecureStore too. */
export async function deleteKey(record: CryptoKeyRecord): Promise<void> {
  if (record.hasPrivate) {
    await deleteSecret(record.kind === 'pgp' ? pgpSecretId(record.id) : smimeSecretId(record.id));
    // Another certificate of the same key still needs its passphrase.
    const shared = ownKeys().some((k) => k.id !== record.id && passphraseId(k) === passphraseId(record));
    if (!shared) await forgetPassphrase(record);
  }
  if (!ownKeys().some((k) => k.id !== record.id && passphraseId(k) === passphraseId(record))) sessionPassphrases.delete(passphraseId(record));
  if (record.kind === 'pgp') unlockedPgp.delete(record.id);
  else unlockedSmime.delete(record.id);
  useCryptoKeysStore.getState().remove(record.kind, record.id);
  notify();
}

/** The public half to share: armored PGP key or PEM certificate. */
export async function exportPublic(record: CryptoKeyRecord): Promise<string> {
  if (record.kind === 'pgp') return record.publicKeyArmored;
  const { derToPem } = await import('./smime/certificate');
  return derToPem(base64Decode(record.certificate));
}

// ── set up encryption and key backups ─────────────────────────────────
// rootiest-wks docs/key-backup.md. The member's key is protected with the
// recovery phrase, on the device as in the backup, and the phrase is kept
// the way the unlock mode says, like any other key's passphrase.

/**
 * Make the member's key for `emails` (the default sending identity first),
 * protected with `phrase`, keep it, and keep the phrase as `mode` says.
 * Resolves with the record; the key is unlocked for this session.
 */
export async function setUpMemberKey(opts: {
  name: string;
  emails: string[];
  phrase: string;
  mode: KeyUnlockMode;
  prompt?: string;
  date?: Date;
  /** The phrase is the managed phrase (rootiest-wks #21). */
  managed?: boolean;
}): Promise<PgpKeyRecord> {
  const phrase = normalizePhrase(opts.phrase);
  const armored = await createMemberKey({ name: opts.name, emails: opts.emails, passphrase: phrase, date: opts.date });
  const record: PgpKeyRecord = { ...(await importPgpKey(armored, phrase, 'setup')), recovery: true, ...(opts.managed ? { managed: true } : {}) };
  upsert(record);
  await rememberPassphrase(record, phrase, opts.mode, opts.prompt);
  return record;
}

/** The keys that go in the backup: protected with the recovery phrase, the current one first, then replaced ones, newest first. */
export function recoveryKeys(): PgpKeyRecord[] {
  return records()
    .filter((k): k is PgpKeyRecord => k.kind === 'pgp' && k.hasPrivate && !!k.recovery)
    .sort((a, b) => Number(!!a.revoked) - Number(!!b.revoked) || Date.parse(b.created) - Date.parse(a.created));
}

/** The member's current (not replaced) recovery key, if any. */
export function currentRecoveryKey(): PgpKeyRecord | undefined {
  return recoveryKeys().find((k) => !k.revoked);
}

// A replacement is under way: renewal waits, and a second one is refused.
let replacing = false;

/** Is the member's key being replaced right now (renewal waits)? */
export function isReplacing(): boolean {
  return replacing;
}

/**
 * Check that `phrase` opens the member's current recovery key, before a
 * new phrase is shown for a replacement. KeyBackupPhraseError otherwise.
 */
export async function checkRecoveryPhrase(phrase: string): Promise<void> {
  const current = currentRecoveryKey();
  if (!current) throw new Error('There is no key to replace');
  const secret = await getSecret(pgpSecretId(current.id));
  if (!secret) throw new Error('The private key is missing from the secure storage');
  try {
    await unlockPrivateKey(secret, normalizePhrase(phrase));
  } catch (err) {
    if (err instanceof PgpWrongPassphraseError) throw new KeyBackupPhraseError();
    throw err;
  }
}

/**
 * Revoke and replace (rootiest-wks #10). The current recovery key is
 * revoked as superseded but kept, so old mail stays readable; a new key for
 * the same addresses and name is made with `newPhrase` and becomes the
 * current one; every recovery key, the replaced ones included, is moved to
 * `newPhrase`, so one phrase still opens the whole backup and the old one
 * opens none. The phrase is kept as `mode` says for every one of them.
 *
 * Everything is done in memory first: `oldPhrase` must open every recovery
 * key (KeyBackupPhraseError otherwise) and the revocation, the new key and
 * the re-protection must succeed before anything is stored. Publishing the
 * new key and refreshing the backup are the caller's.
 */
export async function replaceMemberKey(opts: {
  oldPhrase: string;
  newPhrase: string;
  mode: KeyUnlockMode;
  prompt?: string;
  date?: Date;
  /** A managed key keeps the managed phrase: the member never sees it. */
  managed?: boolean;
}): Promise<{ previous: PgpKeyRecord; current: PgpKeyRecord }> {
  const oldPhrase = normalizePhrase(opts.oldPhrase);
  const newPhrase = normalizePhrase(opts.newPhrase);
  if (!isValidPhrase(newPhrase)) throw new Error('The new recovery phrase is not valid');
  if (oldPhrase === newPhrase && !opts.managed) throw new Error('The new recovery phrase must differ from the old one');
  if (replacing) throw new Error('A key is already being replaced');
  replacing = true;
  // S/MIME entries kept for the backup are locked with the old phrase; new ones are made with the new one.
  await (await import('./smime-key-backup')).forgetKeptEntries().catch(() => undefined);
  try {
    const old = currentRecoveryKey();
    if (!old) throw new Error('There is no key to replace');

    // 1. Open every recovery key with the current phrase.
    const opened: { record: PgpKeyRecord; stored: string; key: OpenPgp.PrivateKey }[] = [];
    for (const record of recoveryKeys()) {
      const stored = await getSecret(pgpSecretId(record.id));
      if (!stored) throw new Error('The private key is missing from the secure storage');
      try {
        opened.push({ record, stored, key: await unlockPrivateKey(stored, oldPhrase) });
      } catch (err) {
        if (err instanceof PgpWrongPassphraseError) throw new KeyBackupPhraseError();
        throw err;
      }
    }

    // 2. Revoke the current key and make the new one.
    const openpgp = await (await import('./openpgp-module')).loadOpenPgp();
    const oldKey = opened.find((o) => o.record.id === old.id)!.key;
    const { privateKey: revoked } = await openpgp.revokeKey({
      key: oldKey,
      reasonForRevocation: { flag: openpgp.enums.reasonForRevocation.keySuperseded, string: 'replaced by a new key' },
      date: opts.date,
      format: 'object',
    });
    const name = /^(.*?)\s*<[^>]+>\s*$/.exec(old.userIDs[0] ?? '')?.[1]?.trim() ?? '';
    const newArmored = await createMemberKey({ name, emails: old.emails, passphrase: newPhrase, date: opts.date });
    const newKey = await unlockPrivateKey(newArmored, newPhrase);
    const current: PgpKeyRecord = { ...pgpRecord(await inspectKey(newArmored), true, 'setup'), recovery: true, ...(opts.managed ? { managed: true } : {}) };

    // 3. Every recovery key under the new phrase; the current one revoked.
    const moved = [];
    for (const o of opened) {
      const isOld = o.record.id === old.id;
      const key = isOld ? revoked : o.key;
      const armored = (await protectForGnupg(key, newPhrase)).armor();
      const record: PgpKeyRecord = isOld ? { ...o.record, revoked: true, publicKeyArmored: revoked.toPublic().armor() } : o.record;
      moved.push({ record, armored, key, stored: o.stored });
    }

    // 4. Keep them. Should the secure storage fail halfway, put back what was there.
    const written: typeof moved = [];
    try {
      await setSecret(pgpSecretId(current.id), newArmored);
      for (const m of moved) {
        await setSecret(pgpSecretId(m.record.id), m.armored);
        written.push(m);
      }
    } catch (err) {
      for (const m of written) await setSecret(pgpSecretId(m.record.id), m.stored).catch(() => undefined);
      await deleteSecret(pgpSecretId(current.id)).catch(() => undefined);
      throw err;
    }
    for (const m of moved) {
      upsert(m.record);
      unlockedPgp.set(m.record.id, m.key);
      sessionPassphrases.set(passphraseId(m.record), newPhrase);
    }
    upsert(current);
    unlockedPgp.set(current.id, newKey);
    sessionPassphrases.set(passphraseId(current), newPhrase);
    notify();

    // 5. The new phrase, kept as the unlock mode says, for every key; the old one nowhere.
    for (const record of [current, ...moved.map((m) => m.record)]) {
      if (opts.mode === 'passphrase') await forgetPassphrase(record).catch(() => undefined);
      else await rememberPassphrase(record, newPhrase, opts.mode, opts.prompt);
    }
    return { previous: moved.find((m) => m.record.id === old.id)!.record, current };
  } finally {
    replacing = false;
  }
}

/** The recovery phrase, when it was typed or unlocked this session (normalized), else undefined. */
export function recoveryPhraseInSession(): string | undefined {
  for (const record of recoveryKeys()) {
    const phrase = sessionPassphrases.get(passphraseId(record));
    if (phrase) return normalizePhrase(phrase);
  }
  return undefined;
}

/** The key backup file for the member's keys, armored (see key-backup.ts). */
export async function memberBackup(): Promise<string> {
  const armored: string[] = [];
  for (const record of recoveryKeys()) {
    const secret = await getSecret(pgpSecretId(record.id));
    if (!secret) throw new Error('The private key is missing from the secure storage');
    armored.push(secret);
  }
  return buildBackup(armored);
}

/**
 * Restore a key backup with its recovery phrase: every key in it is kept,
 * marked as a recovery key, and the phrase kept as `mode` says. Throws
 * KeyBackupFormatError or KeyBackupPhraseError before anything is stored.
 */
export async function restoreBackup(text: string, phrase: string, mode: KeyUnlockMode, prompt?: string, opts: { managed?: boolean } = {}): Promise<PgpKeyRecord[]> {
  const normalized = normalizePhrase(phrase);
  const keys = await readBackup(text, normalized);
  const restored: PgpKeyRecord[] = [];
  for (const key of keys) {
    const record: PgpKeyRecord = { ...(await importPgpKey(key.armored, normalized, 'backup')), recovery: true, ...(opts.managed ? { managed: true } : {}) };
    upsert(record);
    await rememberPassphrase(record, normalized, mode, prompt);
    restored.push(record);
  }
  // The S/MIME keys of the server copy, under the same phrase (rootiest-wks docs/key-backup.md).
  try {
    const server = await import('../../api/key-backup-server');
    if (server.serverBackupAvailable()) {
      const found = await server.fetchServerBackup();
      if (found?.smime.length) await (await import('./smime-key-backup')).restoreBackupEntries(found.smime, normalized);
    }
  } catch (err) {
    console.warn('[keyring] S/MIME keys from the backup were not restored', err instanceof Error ? err.message : err);
  }
  return restored;
}

/**
 * Import a private key file of any kind: a key backup with its recovery
 * phrase, or another key with its passphrase, exactly as typed.
 */
export async function importKeyFile(text: string, secret: string, mode: KeyUnlockMode, prompt?: string): Promise<PgpKeyRecord[]> {
  const marked = isMarkedBackup(text);
  let refused: unknown;
  if (marked || isValidPhrase(secret)) {
    try {
      return await restoreBackup(text, secret, mode, prompt);
    } catch (err) {
      if (!(err instanceof KeyBackupPhraseError || err instanceof KeyBackupFormatError)) throw err;
      refused = err;
    }
  }
  let record: PgpKeyRecord;
  try {
    record = await importPgpKey(text, secret);
  } catch (err) {
    throw marked ? refused : err;
  }
  await rememberPassphrase(record, secret, mode, prompt);
  return [record];
}

/**
 * Renew the member's current recovery keys that are due (less than 180 days
 * left), when they are unlocked and their phrase is known this session.
 * Replaced (revoked) keys are left as they are. Resolves with the renewed
 * records; publishing them and refreshing the backup is the caller's.
 */
export async function renewDueRecoveryKeys(now = new Date()): Promise<PgpKeyRecord[]> {
  if (replacing) return [];
  const renewed: PgpKeyRecord[] = [];
  for (const record of recoveryKeys()) {
    if (!renewalDue(record.expiration, now.getTime())) continue;
    const unlocked = unlockedPgp.get(record.id);
    const phrase = sessionPassphrases.get(passphraseId(record));
    if (record.revoked || !unlocked || !phrase || (await unlocked.isRevoked())) continue;
    const armored = await renewMemberKey(unlocked, phrase, now);
    const info = await inspectKey(armored);
    await setSecret(pgpSecretId(record.id), armored);
    unlockedPgp.set(record.id, await unlockPrivateKey(armored, phrase));
    const next: PgpKeyRecord = { ...record, expiration: info.expiration, publicKeyArmored: info.publicKeyArmored };
    upsert(next);
    renewed.push(next);
  }
  if (renewed.length) notify();
  return renewed;
}

// ── managed keys (rootiest-wks #21) ──────────────────────────────────

/**
 * Move every recovery key to `newPhrase` (switching between keeping your
 * own key and a managed one): the same keys, nothing revoked, each
 * protected with the new phrase on the device, and marked managed or not
 * (`managed`). `oldPhrase` must open every one (KeyBackupPhraseError
 * otherwise, before anything is stored). The new phrase is kept as `mode`
 * says, the old one nowhere. Storing the new backup is the caller's.
 */
export async function changeRecoveryPhrase(opts: {
  oldPhrase: string;
  newPhrase: string;
  managed: boolean;
  mode: KeyUnlockMode;
  prompt?: string;
}): Promise<PgpKeyRecord[]> {
  const oldPhrase = normalizePhrase(opts.oldPhrase);
  const newPhrase = normalizePhrase(opts.newPhrase);
  if (!isValidPhrase(newPhrase)) throw new Error('The new recovery phrase is not valid');
  if (replacing) throw new Error('A key is already being replaced');
  replacing = true;
  try {
    const opened: { record: PgpKeyRecord; stored: string; key: OpenPgp.PrivateKey }[] = [];
    for (const record of recoveryKeys()) {
      const stored = await getSecret(pgpSecretId(record.id));
      if (!stored) throw new Error('The private key is missing from the secure storage');
      try {
        opened.push({ record, stored, key: await unlockPrivateKey(stored, oldPhrase) });
      } catch (err) {
        if (err instanceof PgpWrongPassphraseError) throw new KeyBackupPhraseError();
        throw err;
      }
    }
    if (!opened.length) throw new Error('There is no key to protect');

    const moved = [];
    for (const o of opened) {
      const armored = (await protectForGnupg(o.key, newPhrase)).armor();
      const { managed: _was, ...rest } = o.record;
      const record: PgpKeyRecord = { ...rest, ...(opts.managed ? { managed: true } : {}) };
      moved.push({ record, armored, key: o.key, stored: o.stored });
    }

    // Should the secure storage fail halfway, put back what was there.
    const written: typeof moved = [];
    try {
      for (const m of moved) {
        await setSecret(pgpSecretId(m.record.id), m.armored);
        written.push(m);
      }
    } catch (err) {
      for (const m of written) await setSecret(pgpSecretId(m.record.id), m.stored).catch(() => undefined);
      throw err;
    }
    for (const m of moved) {
      upsert(m.record);
      unlockedPgp.set(m.record.id, m.key);
      sessionPassphrases.set(passphraseId(m.record), newPhrase);
    }
    notify();
    for (const m of moved) {
      if (opts.mode === 'passphrase') await forgetPassphrase(m.record).catch(() => undefined);
      else await rememberPassphrase(m.record, newPhrase, opts.mode, opts.prompt);
    }
    return moved.map((m) => m.record);
  } finally {
    replacing = false;
  }
}

/**
 * Unlock every recovery key with `phrase` (the managed phrase, from a
 * sign-in) for this session, and keep it as `mode` says. Resolves with how
 * many opened; a key the phrase doesn't open is left locked.
 */
export async function unlockRecoveryKeys(phrase: string, mode: KeyUnlockMode, prompt?: string): Promise<number> {
  let opened = 0;
  for (const record of recoveryKeys()) {
    try {
      if (!isUnlocked(record)) await unlock(record, phrase);
      await rememberPassphrase(record, normalizePhrase(phrase), mode, prompt);
      opened++;
    } catch {
      // not under this phrase
    }
  }
  // Managed Rootiest certificates open with the same phrase. Kept for them
  // only when there is no managed OpenPGP key here to keep it with.
  if ((await unlockManagedCertificates(phrase)) > 0) {
    const certificate = rootiestCertificates().find(isManagedCertificate);
    if (certificate && !recoveryKeys().some((k) => k.managed)) await rememberPassphrase(certificate, normalizePhrase(phrase), mode, prompt);
    notify();
  }
  return opened;
}

// ── lookups ──────────────────────────────────────────────────────────

/** Your own key for signing from this address. */
export function ownKeyFor(kind: CryptoKeyRecord['kind'], email: string): CryptoKeyRecord | undefined {
  const mine = keysForEmail(records(), email).filter((k) => k.kind === kind && k.hasPrivate && isRecordCurrent(k) && !(k.kind === 'pgp' && k.revoked));
  if (kind === 'smime') {
    // Of two certificates (a renewed one and the one it replaces), the one that lasts longer.
    const newest = (mine as SmimeCertRecord[]).slice().sort((a, b) => Date.parse(b.notAfter) - Date.parse(a.notAfter));
    return newest.find((k) => k.canSign) ?? newest[0];
  }
  return mine[0];
}

/** What your own S/MIME certificates for this address can do (#88). */
export function ownSmimeUses(email: string): { signer: boolean; opener: boolean } {
  const mine = keysForEmail(records(), email).filter((k): k is SmimeCertRecord => k.kind === 'smime' && k.hasPrivate && isRecordCurrent(k));
  return { signer: mine.some((k) => k.canSign), opener: mine.some((k) => k.canEncrypt) };
}

/**
 * Your own key to encrypt a draft from this address to; the newest
 * certificate after a renewal. The public half does, so it may be locked.
 */
export function draftKeyFor(kind: CryptoKeyRecord['kind'], email: string): CryptoKeyRecord | undefined {
  if (kind === 'pgp') return ownKeyFor(kind, email);
  const mine = keysForEmail(records(), email)
    .filter((k): k is SmimeCertRecord => k.kind === 'smime' && k.hasPrivate && isRecordCurrent(k))
    .sort((a, b) => Date.parse(b.notBefore) - Date.parse(a.notBefore));
  return mine.find((k) => k.canEncrypt) ?? mine[0];
}

export function ownKeys(kind?: CryptoKeyRecord['kind']): CryptoKeyRecord[] {
  return records().filter((k) => k.hasPrivate && (!kind || k.kind === kind));
}

export function allPgpPublicKeys(): string[] {
  return records().filter((k): k is PgpKeyRecord => k.kind === 'pgp').map((k) => k.publicKeyArmored);
}

/**
 * Save a public key that came in a message from `email`, when the user asks
 * to (the reader's banner offers it). Refused unless one of the key's user
 * ids is that address: a sender must not plant a key for someone else.
 */
export async function savePgpKeyFor(armored: string, email: string): Promise<PgpKeyRecord> {
  const info = await inspectKey(armored);
  if (info.isPrivate) throw new Error('Only a public key can be saved from a message');
  // Only a key for the sender alone (see keyNamesOnly).
  if (!keyNamesOnly(info, email)) throw new Error('The key is not for ' + email + ' alone');
  const known = records().find((k): k is PgpKeyRecord => k.kind === 'pgp' && k.id === info.fingerprint.toLowerCase());
  if (known) return known;
  const record = pgpRecord(info, false, 'message');
  upsert(record);
  // Open messages verify again with the key.
  notify();
  return record;
}

/** Did the user import or trust the certificate with this fingerprint? */
function trustsCertificate(fingerprint: string): boolean {
  return records().some((k) => k.kind === 'smime' && k.id === fingerprint && isChosenCertificate(k));
}

/**
 * Trust the certificate of a valid S/MIME signature on a message from
 * `fromEmail`, when the user asks to (the reader's banner shows its addresses
 * and fingerprint): signatures made with it verify, and mail to its addresses
 * is encrypted to it. Refused unless it names `fromEmail`. Called through
 * smime-trusted.ts, which lists it under the trusted certificates too.
 */
export async function trustSignerCertificate(der: Uint8Array, fromEmail: string): Promise<void> {
  const { describeCertificate } = await import('./smime/certificate');
  const info = await describeCertificate(der);
  if (!info.emailAddresses.includes(fromEmail.trim().toLowerCase())) throw new Error('The certificate is not for ' + fromEmail);
  if (!trustsCertificate(info.fingerprint)) upsert({ ...smimeRecord(info, der, [], false, 'message'), trusted: true });
  // Open messages verify again with the certificate.
  notify();
}

/** Take back trustSignerCertificate: the certificate stays listed, but vouches for nothing. */
export function distrustCertificate(fingerprint: string): void {
  const record = records().find((k): k is SmimeCertRecord => k.kind === 'smime' && k.id === fingerprint && k.trusted === true);
  if (record) upsert({ ...record, trusted: undefined });
}
