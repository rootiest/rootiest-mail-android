// S/MIME keys in the server copy of the key backup (rootiest-wks
// docs/key-backup.md, "S/MIME keys"; #95). Each of the member's own S/MIME
// keys goes to the server beside the OpenPGP backup as PKCS #8, PBES2
// (PBKDF2-HMAC-SHA256, 100 000 iterations, AES-256-CBC), locked with the
// recovery phrase, so a new device (here or in the webmail) gets it back
// with the OpenPGP keys. Not a managed Rootiest certificate: the service
// holds that key.
//
// The app keeps the phrase and each unlocked key for the session
// (keyring.ts), so an entry is made whenever both are open, and kept on the
// device (it is locked with the phrase): a backup stored later takes the
// entries kept here, beside the ones already on the server (the webmail's,
// or keys not unlocked here yet). Replacing the key with a new phrase
// forgets the kept entries.
//
// Restoring adds each entry the phrase opens as a .p12 under the phrase,
// unlocked for the session.

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as asn1js from 'asn1js';
import { toArrayBuffer, webCrypto } from './provider';
import { computeFingerprint, derToPem, pemToDer } from './smime/certificate';
import { openEncryptedKey } from './smime/encrypted-key';
import { base64Decode } from './mime';
import { normalizePhrase } from './recovery-phrase';
import { currentKeyAccount } from './key-account';
import type { SmimeCertRecord } from '../../stores/crypto-keys-store';

export interface SmimeBackupEntry {
  certificate: string;
  chain: string[];
  /** PKCS #8, PBES2, under the recovery phrase. */
  encryptedKey: string;
}

export const BACKUP_ITERATIONS = 100_000;
const ENTRIES_KEY = 'rootiest.smimeBackup.v1';
const OID_PBES2 = '1.2.840.113549.1.5.13';
const OID_PBKDF2 = '1.2.840.113549.1.5.12';
const OID_HMAC_SHA256 = '1.2.840.113549.2.9';
const OID_AES256_CBC = '2.16.840.1.101.3.4.1.42';

const storageKey = () => {
  const account = currentKeyAccount();
  return account ? `${ENTRIES_KEY}:${account}` : ENTRIES_KEY;
};

async function keptEntries(): Promise<Record<string, SmimeBackupEntry>> {
  try {
    const raw = await AsyncStorage.getItem(storageKey());
    const kept = raw ? JSON.parse(raw) : {};
    return kept && typeof kept === 'object' && !Array.isArray(kept) ? kept : {};
  } catch {
    return {};
  }
}

async function saveKept(kept: Record<string, SmimeBackupEntry>): Promise<void> {
  await AsyncStorage.setItem(storageKey(), JSON.stringify(kept));
}

/** `pkcs8` as EncryptedPrivateKeyInfo PEM, PBES2 under `password` (UTF-8). */
export async function sealEncryptedKey(pkcs8: Uint8Array, password: string, iterations = BACKUP_ITERATIONS): Promise<string> {
  const subtle = webCrypto().subtle;
  const salt = webCrypto().getRandomValues(new Uint8Array(16));
  const iv = webCrypto().getRandomValues(new Uint8Array(16));
  const material = await subtle.importKey('raw', toArrayBuffer(new TextEncoder().encode(password)), 'PBKDF2', false, ['deriveKey']);
  const key = await subtle.deriveKey(
    { name: 'PBKDF2', salt: toArrayBuffer(salt), iterations, hash: 'SHA-256' },
    material, { name: 'AES-CBC', length: 256 }, false, ['encrypt'],
  );
  const encrypted = new Uint8Array(await subtle.encrypt({ name: 'AES-CBC', iv: toArrayBuffer(iv) }, key, toArrayBuffer(pkcs8)));
  const info = new asn1js.Sequence({
    value: [
      new asn1js.Sequence({
        value: [
          new asn1js.ObjectIdentifier({ value: OID_PBES2 }),
          new asn1js.Sequence({
            value: [
              new asn1js.Sequence({
                value: [
                  new asn1js.ObjectIdentifier({ value: OID_PBKDF2 }),
                  new asn1js.Sequence({
                    value: [
                      new asn1js.OctetString({ valueHex: toArrayBuffer(salt) }),
                      new asn1js.Integer({ value: iterations }),
                      new asn1js.Sequence({ value: [new asn1js.ObjectIdentifier({ value: OID_HMAC_SHA256 }), new asn1js.Null()] }),
                    ],
                  }),
                ],
              }),
              new asn1js.Sequence({
                value: [new asn1js.ObjectIdentifier({ value: OID_AES256_CBC }), new asn1js.OctetString({ valueHex: toArrayBuffer(iv) })],
              }),
            ],
          }),
        ],
      }),
      new asn1js.OctetString({ valueHex: toArrayBuffer(encrypted) }),
    ],
  });
  return derToPem(new Uint8Array(info.toBER(false)), 'ENCRYPTED PRIVATE KEY');
}

/** Is this one of the keys the backup carries? (Not a managed Rootiest certificate.) */
export function backedUp(record: SmimeCertRecord): boolean {
  return record.kind === 'smime' && record.hasPrivate && !record.rootiest?.managed;
}

/**
 * Make the entries of `records` (unlocked: `pkcs8Of` gives the key) that
 * aren't kept yet, locked with `phrase`. Resolves with the number made.
 */
export async function keepEntries(
  records: SmimeCertRecord[],
  pkcs8Of: (id: string) => Uint8Array | undefined,
  phrase: string,
): Promise<number> {
  const kept = await keptEntries();
  const tidy = normalizePhrase(phrase);
  let added = 0;
  for (const record of records) {
    if (!backedUp(record) || kept[record.fingerprint]) continue;
    const pkcs8 = pkcs8Of(record.id);
    if (!pkcs8) continue;
    kept[record.fingerprint] = {
      certificate: derToPem(base64Decode(record.certificate)),
      chain: record.chain.map((c) => derToPem(base64Decode(c))),
      encryptedKey: await sealEncryptedKey(pkcs8, tidy),
    };
    added++;
  }
  if (added) await saveKept(kept);
  return added;
}

/** Are there entries kept here the server may not have yet? */
export async function hasKeptEntries(): Promise<boolean> {
  return Object.keys(await keptEntries()).length > 0;
}

/** A new phrase: the kept entries are locked with the old one. */
export async function forgetKeptEntries(): Promise<void> {
  await AsyncStorage.removeItem(storageKey());
}

const squash = (pem: string) => pem.replace(/\s+/g, '');

/** The `smime` list for a store: the server's (`current`), with each entry kept here in place of the one for the same certificate. */
export async function backupEntries(current: SmimeBackupEntry[] = []): Promise<SmimeBackupEntry[]> {
  const kept = Object.values(await keptEntries());
  const ours = new Set(kept.map((e) => squash(e.certificate)));
  return [...current.filter((e) => !ours.has(squash(e.certificate))), ...kept];
}

/**
 * After a restore with `phrase`: add each entry it opens that this device
 * doesn't have, as a .p12 under the phrase, unlocked. Resolves with the
 * number added; an entry the phrase doesn't open is skipped.
 */
export async function restoreBackupEntries(entries: SmimeBackupEntry[], phrase: string): Promise<number> {
  if (!entries.length) return 0;
  const tidy = normalizePhrase(phrase);
  const keyring = await import('./keyring');
  const { buildPkcs12 } = await import('./smime/pkcs12');
  const have = new Set(keyring.ownKeys('smime').map((r) => r.fingerprint));
  let added = 0;
  for (const entry of entries) {
    let pkcs8: Uint8Array | undefined;
    try {
      const der = pemToDer(entry.certificate);
      if (have.has(await computeFingerprint(der))) continue;
      pkcs8 = await openEncryptedKey(entry.encryptedKey, tidy);
      const p12 = await buildPkcs12(pkcs8, der, (entry.chain ?? []).map((c) => pemToDer(c)), tidy);
      const [record] = await keyring.importPkcs12File(p12, tidy);
      have.add(record.fingerprint);
      added++;
    } catch {
      // Not opened with this phrase, or not a certificate we can read: skipped.
    } finally {
      pkcs8?.fill(0);
    }
  }
  return added;
}
