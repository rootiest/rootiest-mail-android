// "Get a Rootiest certificate" (rootiest/rootiest-infra#342, #95): an
// S/MIME certificate from the Rootiest members CA for the member's own
// addresses (api/smime-cert-server.ts), kept as one of the member's S/MIME
// keys (keyring.ts), so it signs, opens mail and is chosen like a key
// imported from a .p12. The webmail's Encryption plugin does the same (its
// src/rootiest/smime-certificate.js); this follows it.
//
// - A member's own key: a P-384 key made on the device. Its PKCS #8 signs
//   the service's challenge, and once the certificate is back it goes into
//   a .p12 under a passphrase the member picks, which is then imported
//   exactly as a .p12 file is (stored in the secure storage, unlocked with
//   that passphrase or as "Unlock your keys" says). The raw key bytes are
//   wiped.
// - A managed member's key: the service makes it and keeps it under the
//   managed phrase (PKCS #8, PBES2). It is stored as it came and opened
//   with the phrase the app gets through key release, as the managed
//   OpenPGP key is. No passphrase of its own.
// - Addresses: the service lists the ones the member may certify
//   (`available`); a certificate holds the ones the member chose, at most
//   20. "Change addresses" gets a new certificate for the same key with
//   another choice, and the service takes the members CA's DNS records off
//   the addresses left out.
// - Renewal: when the newest Rootiest certificate has under 30 days left,
//   it is renewed when the app starts or a key is unlocked: a managed
//   member's by asking for a new one, a member's own key by signing a new
//   challenge with it, once it is unlocked. It keeps the certificate's
//   addresses, less any no longer available. At most one try a day, kept
//   across restarts. The old certificate stays: mail encrypted to it still
//   opens.
//
// The key backup holds one OpenPGP key block, so it can't carry this key:
// a member's own key lives on this device only (the settings say so).

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  fetchCertificates, fetchChallenge, issueCertificate, publishAgain, smimeCertServerAvailable,
  type Issued, type MemberCertificates,
} from '../../api/smime-cert-server';
import { useCryptoKeysStore, type RootiestCertificateMeta, type SmimeCertRecord } from '../../stores/crypto-keys-store';
import {
  importPkcs12File, isUnlocked, onUnlockChange, storeManagedCertificate, storeRenewedCertificate, unlock, unlockedSmimeKey,
} from './keyring';
import { currentKeyAccount, visibleKeys } from './key-account';
import { releaseStatus } from './managed-key';
import { base64Decode, base64Encode } from './mime';
import { toArrayBuffer, webCrypto } from './provider';

/** A certificate with less than this left is renewed. */
export const RENEW_BEFORE_MS = 30 * 86_400_000;
/** At most one renewal try in this long. */
export const RENEW_INTERVAL_MS = 86_400_000;
const RENEW_TRIED_KEY = 'rootiestCertificate.renewTried';

/** The curve of a key made here. */
export const KEY_CURVE = 'P-384';
/** The most addresses one certificate holds (the service's limit). */
export const MAX_ADDRESSES = 20;
const HASH_FOR: Record<string, string> = { 'P-256': 'SHA-256', 'P-384': 'SHA-384', 'P-521': 'SHA-512' };

export type RootiestCertificate = SmimeCertRecord & { rootiest: RootiestCertificateMeta };

/** An Error with a `code`, as the service's errors have. */
export function coded(code: string, message?: string): Error & { code: string } {
  return Object.assign(new Error(message || code), { code });
}

// ── Records ─────────────────────────────────────────────────────────

/** Whether `record` is one of the member's keys with a Rootiest certificate. */
export function isRootiestCertificate(record: unknown): record is RootiestCertificate {
  const r = record as SmimeCertRecord | undefined;
  return !!r && r.kind === 'smime' && !!r.rootiest && typeof r.rootiest === 'object' && r.hasPrivate;
}

const endOf = (record: SmimeCertRecord | undefined) => {
  const end = Date.parse(record?.notAfter ?? '');
  return Number.isNaN(end) ? 0 : end;
};

const issuedOf = (record: RootiestCertificate) => {
  const at = Date.parse(record.rootiest.issuedAt || record.notBefore);
  return Number.isNaN(at) ? 0 : at;
};

/** The active account's Rootiest certificates, newest first (by expiry, then by when they were issued). */
export function rootiestRecords(): RootiestCertificate[] {
  return visibleKeys().filter(isRootiestCertificate).sort((a, b) => endOf(b) - endOf(a) || issuedOf(b) - issuedOf(a));
}

/**
 * The member's current Rootiest certificate (the one that lasts longest;
 * of two that end together, as when the CA's own expiry caps both, the
 * later one), or undefined.
 */
export function currentCertificate(): RootiestCertificate | undefined {
  return rootiestRecords()[0];
}

/** Whether `record` has less than 30 days left (or none). */
export function renewalDue(record: SmimeCertRecord | undefined, now = Date.now()): boolean {
  return endOf(record) - now < RENEW_BEFORE_MS;
}

/** The addresses on `record`'s certificate, lower-cased. */
export function certificateAddressList(record: SmimeCertRecord | undefined): string[] {
  const list = record?.rootiest?.addresses?.length ? record.rootiest.addresses : record?.emails ?? [];
  return [...new Set(list.map((a) => String(a).toLowerCase()))];
}

/** `addresses` in the order the picker shows them: by local part, then domain. */
export function sortAddresses(addresses: string[]): string[] {
  const split = (a: string) => {
    const at = a.lastIndexOf('@');
    return at < 0 ? [a, ''] : [a.slice(0, at), a.slice(at + 1)];
  };
  return [...addresses].sort((a, b) => {
    const [la, da] = split(a.toLowerCase());
    const [lb, db] = split(b.toLowerCase());
    return la.localeCompare(lb) || da.localeCompare(db);
  });
}

function curveOf(record: SmimeCertRecord): string {
  const alg = String(record.algorithm || '');
  if (alg.includes('P256') || alg.includes('P-256')) return 'P-256';
  if (alg.includes('P521') || alg.includes('P-521')) return 'P-521';
  return 'P-384';
}

async function spkiOf(certificate: Uint8Array): Promise<Uint8Array> {
  const { parseCertificateDer } = await import('./smime/certificate');
  return new Uint8Array(parseCertificateDer(certificate).subjectPublicKeyInfo.toSchema().toBER(false));
}

async function keyIdOf(spki: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await webCrypto().subtle.digest('SHA-256', toArrayBuffer(spki)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The certificate and chain of an issued or held certificate, as DER. */
async function derOf(pem: string, chain: string[]): Promise<{ certificate: Uint8Array; chain: Uint8Array[] }> {
  const { pemToDer } = await import('./smime/certificate');
  return { certificate: pemToDer(pem), chain: chain.map((c) => pemToDer(c)) };
}

async function metaFor(certificate: Uint8Array, meta: Partial<RootiestCertificateMeta>): Promise<RootiestCertificateMeta> {
  const { describeCertificate } = await import('./smime/certificate');
  const info = await describeCertificate(certificate);
  return {
    serial: String(meta.serial || '').toLowerCase(),
    managed: !!meta.managed,
    keyId: await keyIdOf(await spkiOf(certificate)),
    smimea: meta.smimea || {},
    addresses: meta.addresses?.length ? meta.addresses.map((a) => a.toLowerCase()) : info.emailAddresses,
    issuedAt: meta.issuedAt || new Date().toISOString(),
  };
}

// ── Proof of possession ─────────────────────────────────────────────

function derLength(n: number): number[] {
  if (n < 0x80) return [n];
  const out: number[] = [];
  for (let v = n; v > 0; v >>= 8) out.unshift(v & 0xff);
  return [0x80 | out.length, ...out];
}

function derInteger(bytes: Uint8Array): number[] {
  let i = 0;
  while (i < bytes.length - 1 && bytes[i] === 0) i++;
  const body = bytes[i] & 0x80 ? [0, ...bytes.subarray(i)] : [...bytes.subarray(i)];
  return [0x02, ...derLength(body.length), ...body];
}

/** WebCrypto's raw ECDSA signature (r || s) as a DER ECDSA-Sig-Value. */
export function ecdsaRawToDer(raw: Uint8Array): Uint8Array {
  const half = raw.length / 2;
  const body = [...derInteger(raw.subarray(0, half)), ...derInteger(raw.subarray(half))];
  return new Uint8Array([0x30, ...derLength(body.length), ...body]);
}

export type SignatureEncoding = 'raw' | 'der';

/**
 * Ask for a challenge, sign its message with the PKCS #8 key `pkcs8`, and
 * have the public key `spki` certified, for `addresses` when given (else
 * all the member's). A challenge the service no longer knows (a restart, or
 * too old) is asked for once more. `encoding` is the signature's: 'raw'
 * (r || s, WebCrypto's) or 'der'; the service reads both.
 */
export async function issueWithProof(
  pkcs8: Uint8Array,
  spki: Uint8Array,
  curve = KEY_CURVE,
  encoding: SignatureEncoding = 'raw',
  addresses?: string[],
): Promise<Issued> {
  const subtle = webCrypto().subtle;
  const signingKey = await subtle.importKey('pkcs8', toArrayBuffer(pkcs8), { name: 'ECDSA', namedCurve: curve }, false, ['sign']);
  const chosen = addresses ? { addresses: [...addresses] } : {};
  for (let attempt = 0; ; attempt++) {
    const challenge = await fetchChallenge();
    const raw = new Uint8Array(await subtle.sign(
      { name: 'ECDSA', hash: HASH_FOR[curve] ?? 'SHA-384' }, signingKey, toArrayBuffer(new TextEncoder().encode(challenge.message)),
    ));
    const signature = encoding === 'der' ? ecdsaRawToDer(raw) : raw;
    try {
      return await issueCertificate({ publicKey: base64Encode(spki, 1 << 30), nonce: challenge.nonce, signature: base64Encode(signature, 1 << 30), ...chosen });
    } catch (err) {
      if (attempt === 0 && (err as { code?: string })?.code === 'bad_challenge') continue;
      throw err;
    }
  }
}

// ── Getting a certificate ───────────────────────────────────────────

/**
 * A member's own key: make it on the device, have it certified for
 * `addresses` (else all the member's), and import it with its certificate
 * and chain as a .p12 under `passphrase`, as a .p12 file is imported. It
 * stays unlocked for this session. Nothing is stored unless the
 * certificate comes back.
 */
export async function getOwnCertificate(
  passphrase: string,
  { encoding = 'raw', addresses }: { encoding?: SignatureEncoding; addresses?: string[] } = {},
): Promise<RootiestCertificate> {
  if (!passphrase) throw coded('no_passphrase', 'A passphrase is needed');
  const subtle = webCrypto().subtle;
  const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: KEY_CURVE }, true, ['sign', 'verify']) as CryptoKeyPair;
  const spki = new Uint8Array(await subtle.exportKey('spki', pair.publicKey));
  const pkcs8 = new Uint8Array(await subtle.exportKey('pkcs8', pair.privateKey));
  try {
    const issued = await issueWithProof(pkcs8, spki, KEY_CURVE, encoding, addresses);
    const { certificate, chain } = await derOf(issued.certificate, issued.chain);
    const meta = await metaFor(certificate, { serial: issued.serial, managed: false, smimea: issued.smimea, addresses: issued.addresses });
    const { buildPkcs12 } = await import('./smime/pkcs12');
    const p12 = await buildPkcs12(pkcs8, certificate, chain, passphrase);
    const [record] = await importPkcs12File(p12, passphrase, { rootiest: meta });
    return record as RootiestCertificate;
  } finally {
    pkcs8.fill(0);
  }
}

/**
 * The managed certificates of `found` (the service's `get`) this device
 * doesn't have yet, stored as they came: their keys stay under the managed
 * phrase. Expired ones come too, so mail sent to them stays readable on a
 * new device; they are never the current certificate. `issued` (a fresh
 * issue) gives its SMIMEA outcome.
 */
export async function importManagedCertificates(found: MemberCertificates, issued?: Issued): Promise<RootiestCertificate[]> {
  const have = new Set(rootiestRecords().map((r) => r.rootiest.serial));
  const added: RootiestCertificate[] = [];
  for (const held of [...found.certificates, ...(found.expired ?? [])]) {
    const serial = String(held.serial || '').toLowerCase();
    if (!held.encryptedKey || have.has(serial)) continue;
    const { certificate, chain } = await derOf(held.certificate, found.chain);
    const meta = await metaFor(certificate, {
      serial,
      managed: true,
      smimea: issued && String(issued.serial).toLowerCase() === serial ? issued.smimea : {},
      addresses: held.addresses,
      issuedAt: held.issued,
    });
    added.push(await storeManagedCertificate(certificate, chain, held.encryptedKey, meta) as RootiestCertificate);
    have.add(serial);
  }
  return added;
}

/**
 * A managed member's certificate, for `addresses` when given (else all the
 * member's): the service makes the key; it comes back under the managed
 * phrase, from `get`.
 */
export async function getManagedCertificate({ addresses }: { addresses?: string[] } = {}): Promise<RootiestCertificate | undefined> {
  const issued = await issueCertificate(addresses ? { addresses: [...addresses] } : {});
  const added = await importManagedCertificates(await fetchCertificates(), issued);
  const serial = String(issued.serial).toLowerCase();
  return added.find((r) => r.rootiest.serial === serial) ?? added[0] ?? currentCertificate();
}

/** "Publish again": the SMIMEA records of the newest certificate, written again; its record keeps the outcome. */
export async function publishCertificateAgain(): Promise<{ serial: string; smimea: Record<string, string> }> {
  const { serial, smimea } = await publishAgain();
  const record = rootiestRecords().find((r) => r.rootiest.serial === String(serial).toLowerCase());
  if (record) useCryptoKeysStore.getState().upsert({ ...record, rootiest: { ...record.rootiest, smimea } });
  return { serial, smimea };
}

// ── The settings section ────────────────────────────────────────────

export type SectionLoad =
  | { kind: 'hidden' }
  | { kind: 'ready'; found: MemberCertificates; managed: boolean; current: RootiestCertificate | undefined; imported: number };

/**
 * What Settings > Encryption > Rootiest certificate starts from. Hidden
 * unless the service answers: an account it doesn't serve, a refusal
 * (not_configured when the members CA is off, unauthorized), or no answer
 * at all. A managed member's certificates are theirs on every device: the
 * ones not here yet are kept, their keys under the managed phrase.
 */
export async function loadCertificateSection(): Promise<SectionLoad> {
  if (!smimeCertServerAvailable()) return { kind: 'hidden' };
  let found: MemberCertificates;
  try {
    found = await fetchCertificates();
  } catch {
    return { kind: 'hidden' };
  }
  let managed = found.managed;
  if (!managed) managed = await releaseStatus().then((s) => s.managed, () => false);
  let imported = 0;
  if (managed) {
    try {
      imported = (await importManagedCertificates(found)).length;
    } catch {
      // kept the next time
    }
  }
  return { kind: 'ready', found, managed, current: currentCertificate(), imported };
}

// ── Addresses ───────────────────────────────────────────────────────

/** A new certificate for the same key as `current` (unlocked), for `addresses`; stored as a .p12 under its passphrase. */
async function reissueOwn(current: RootiestCertificate, addresses: string[]): Promise<RootiestCertificate> {
  const opened = unlockedSmimeKey(current.id);
  if (!opened) throw coded('locked', 'The key is locked');
  const spki = await spkiOf(base64Decode(current.certificate));
  const issued = await issueWithProof(opened.pkcs8, spki, curveOf(current), 'raw', addresses);
  const { certificate, chain } = await derOf(issued.certificate, issued.chain);
  const meta = await metaFor(certificate, { serial: issued.serial, managed: false, smimea: issued.smimea, addresses: issued.addresses });
  return await storeRenewedCertificate(current, certificate, chain, meta) as RootiestCertificate;
}

/**
 * "Change addresses": a new certificate for the current one's key, for
 * `addresses`. A member's own key signs a new challenge, as a renewal does;
 * it must be unlocked, or `passphrase` given to unlock it (else this throws
 * code 'locked'; a wrong one, 'bad_passphrase'). A managed member gets a
 * new managed certificate. The service removes the members CA's DNS
 * records of the addresses left out; the new record's SMIMEA outcome says
 * so ('removed').
 */
export async function changeCertificateAddresses(addresses: string[], { passphrase }: { passphrase?: string } = {}): Promise<RootiestCertificate | undefined> {
  const current = currentCertificate();
  if (!current) throw coded('none', 'No Rootiest certificate');
  if (current.rootiest.managed) return getManagedCertificate({ addresses });
  if (!isUnlocked(current)) {
    if (!passphrase) throw coded('locked', 'The key is locked');
    try {
      await unlock(current, passphrase);
    } catch {
      throw coded('bad_passphrase', 'Incorrect passphrase');
    }
  }
  return reissueOwn(current, addresses);
}

/**
 * The addresses a renewal keeps: the current certificate's, less those the
 * service no longer lists as available (when it could say).
 */
async function renewalAddresses(current: RootiestCertificate): Promise<string[]> {
  const keep = certificateAddressList(current);
  let available: string[] | undefined;
  try {
    available = (await fetchCertificates()).available;
  } catch {
    available = undefined;
  }
  if (!Array.isArray(available)) return keep;
  const open = new Set(available.map((a) => a.toLowerCase()));
  return keep.filter((a) => open.has(a));
}

/** Run `issue(addresses)`; when the service refuses some (bad_address), once more without them. */
async function withoutRefused<T>(addresses: string[], issue: (chosen: string[]) => Promise<T>): Promise<T> {
  try {
    return await issue(addresses);
  } catch (err) {
    const e = err as { code?: string; addresses?: unknown };
    const refused = new Set(e?.code === 'bad_address' && Array.isArray(e.addresses) ? (e.addresses as string[]) : []);
    const rest = addresses.filter((a) => !refused.has(a));
    if (!refused.size || !rest.length || rest.length === addresses.length) throw err;
    return issue(rest);
  }
}

// ── Renewal ─────────────────────────────────────────────────────────

function triedKey(): string {
  const account = currentKeyAccount();
  return account ? `${RENEW_TRIED_KEY}:${account}` : RENEW_TRIED_KEY;
}

export type MaintainResult = 'none' | 'current' | 'locked' | 'waiting' | 'renewed' | 'failed';

let maintaining: Promise<MaintainResult> | null = null;

/**
 * Renew the current Rootiest certificate if it has under 30 days left and
 * no try was made in the last day. Resolves with what happened: 'none',
 * 'current', 'locked' (a member's own key, waiting for an unlock),
 * 'waiting' (tried in the last day), 'renewed' or 'failed'.
 */
export function maintainCertificate(now = Date.now()): Promise<MaintainResult> {
  if (!maintaining) maintaining = maintainOnce(now).finally(() => { maintaining = null; });
  return maintaining;
}

async function maintainOnce(now: number): Promise<MaintainResult> {
  const current = currentCertificate();
  if (!current) return 'none';
  if (!renewalDue(current, now)) return 'current';
  const managed = current.rootiest.managed;
  if (!managed && !isUnlocked(current)) return 'locked';

  const key = triedKey();
  const last = Number(await AsyncStorage.getItem(key)) || 0;
  if (now - last < RENEW_INTERVAL_MS && now >= last) return 'waiting';
  await AsyncStorage.setItem(key, String(now));

  try {
    // The same addresses as before: a renewal never widens or narrows the choice by itself.
    const addresses = await renewalAddresses(current);
    if (!addresses.length) throw coded('no_addresses', 'None of the certificate\'s addresses is available any more');
    await withoutRefused(addresses, (chosen) => (managed ? getManagedCertificate({ addresses: chosen }) : reissueOwn(current, chosen)));
    return 'renewed';
  } catch (err) {
    const code = (err as { code?: string })?.code ?? 'error';
    console.warn(`[rootiest-certificate] not renewed now (${code}); tried again tomorrow`);
    return 'failed';
  }
}

/**
 * Renew the member's Rootiest certificate when it is due: now (the app
 * started) and whenever keys are unlocked, while signed in to an account
 * the service answers for. Returns a stop function.
 */
export function startCertificateMaintenance(): () => void {
  const run = () => {
    if (!smimeCertServerAvailable() || !currentCertificate()) return;
    void maintainCertificate().catch(() => undefined);
  };
  // The key list is read from storage after start: look once it is there.
  const persist = useCryptoKeysStore.persist;
  const stopHydration = persist && !persist.hasHydrated() ? persist.onFinishHydration(run) : undefined;
  run();
  const stopUnlocks = onUnlockChange(run);
  return () => {
    stopHydration?.();
    stopUnlocks();
  };
}
