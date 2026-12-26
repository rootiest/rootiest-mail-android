// The PGP keys and S/MIME certificates the app knows (#58): your own (with a
// private key in SecureStore) and other people's (public only). The webmail
// plugins keep the same lists in IndexedDB (repos/plugins/bulwark-gpg/src/
// key-storage.js, repos/plugins/smime/src/key-storage.js).
//
// Only public material and metadata are persisted here (AsyncStorage); a
// private PGP key or a .p12 goes to SecureStore (src/lib/crypto/secret-
// store.ts) under the record's id. The list is per device, not per account:
// a recipient's key is the same whichever account you write from.

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { createPersistStorage } from './persist-storage';
import { useSmimeTrustStore } from './smime-trust-store';

export interface PgpKeyRecord {
  kind: 'pgp';
  /** Lower-case fingerprint. */
  id: string;
  fingerprint: string;
  keyID: string;
  emails: string[];
  userIDs: string[];
  created: string;
  expiration: string | null;
  algorithm: string;
  publicKeyArmored: string;
  /** The private key is in SecureStore under `pgp.<id>`. */
  hasPrivate: boolean;
  /** 'setup': made here by Set up encryption; 'backup': restored from a key backup. */
  source: 'import' | 'keyserver' | 'wkd' | 'message' | 'contact' | 'setup' | 'backup';
  addedAt: string;
  /**
   * Protected with the member's recovery phrase, so it goes in the key
   * backup (rootiest-wks docs/key-backup.md). Only keys from Set up
   * encryption or a restored backup.
   */
  recovery?: boolean;
  /**
   * Revoked by "Revoke and replace" (rootiest-wks #10): kept to read old
   * mail, never used to sign or encrypt.
   */
  revoked?: boolean;
  /**
   * Protected with the managed phrase, which rootiest-wks hands out after a
   * RootiestID sign-in (rootiest-wks #21, lib/crypto/managed-key.ts): its
   * unlock is a sign-in, not a typed phrase.
   */
  managed?: boolean;
  /**
   * The account a recovery key belongs to (its id in the account store,
   * lib/crypto/key-account.ts): only that account sees and uses it. Absent
   * on other keys, which every account shares.
   */
  account?: string;
}

export interface SmimeCertRecord {
  kind: 'smime';
  /** SHA-256 fingerprint of the certificate. */
  id: string;
  fingerprint: string;
  emails: string[];
  subject: string;
  issuer: string;
  serialNumber: string;
  notBefore: string;
  notAfter: string;
  algorithm: string;
  /** Base64 DER. */
  certificate: string;
  chain: string[];
  canSign: boolean;
  canEncrypt: boolean;
  /** The .p12 is in SecureStore under `smime.<id>` (a managed Rootiest certificate's key: see `rootiest`). */
  hasPrivate: boolean;
  source: 'import' | 'message' | 'contact';
  /** The user trusted it from a signed message. */
  trusted?: boolean;
  addedAt: string;
  /**
   * A Rootiest certificate (lib/crypto/rootiest-certificate.ts, rootiest/
   * rootiest-infra#342): from the Rootiest members CA, for the member's own
   * addresses. Its key is a .p12 made on the device like an imported one,
   * or, when `managed`, the key the service keeps, as it came (PKCS #8
   * under the managed phrase).
   */
  rootiest?: RootiestCertificateMeta;
  /** The account a Rootiest certificate belongs to (lib/crypto/key-account.ts): only that account sees it. */
  account?: string;
}

export interface RootiestCertificateMeta {
  /** The service's serial, lower-case hex. */
  serial: string;
  /** The key is the service's, under the managed phrase. */
  managed: boolean;
  /** SHA-256 of the public key, hex: renewed certificates of one key share it. */
  keyId: string;
  /** The service's SMIMEA outcome per address when it was issued (api/smime-cert-server.ts). */
  smimea: Record<string, string>;
  /** The addresses it holds, in the order chosen. */
  addresses: string[];
  issuedAt: string;
}

export type CryptoKeyRecord = PgpKeyRecord | SmimeCertRecord;

interface CryptoKeysState {
  keys: CryptoKeyRecord[];
  /** Add or replace (by kind + id); a public import never drops a private key. */
  upsert: (record: CryptoKeyRecord) => void;
  remove: (kind: CryptoKeyRecord['kind'], id: string) => void;
}

/** Merge a record into the list; a public-only copy keeps the private flag. */
export function upsertRecord(keys: CryptoKeyRecord[], record: CryptoKeyRecord): CryptoKeyRecord[] {
  const i = keys.findIndex((k) => k.kind === record.kind && k.id === record.id);
  if (i < 0) return [...keys, record];
  const prev = keys[i];
  const merged = { ...record, hasPrivate: record.hasPrivate || prev.hasPrivate, source: prev.hasPrivate ? prev.source : record.source } as CryptoKeyRecord;
  // A public copy (a WKD lookup, a key in a message) of a member's own key keeps what makes it theirs.
  if (merged.kind === 'pgp' && prev.kind === 'pgp' && prev.hasPrivate && !record.hasPrivate) {
    for (const flag of ['recovery', 'revoked', 'managed', 'account'] as const) {
      if (prev[flag] !== undefined && merged[flag] === undefined) (merged as unknown as Record<string, unknown>)[flag] = prev[flag];
    }
  }
  if (merged.kind === 'smime' && prev.kind === 'smime' && prev.hasPrivate && !record.hasPrivate) {
    for (const flag of ['rootiest', 'account'] as const) {
      if (prev[flag] !== undefined && merged[flag] === undefined) (merged as unknown as Record<string, unknown>)[flag] = prev[flag];
    }
  }
  const next = keys.slice();
  next[i] = merged;
  return next;
}

export const useCryptoKeysStore = create<CryptoKeysState>()(
  persist(
    (set, get) => ({
      keys: [],
      upsert: (record) => set({ keys: upsertRecord(get().keys, record) }),
      remove: (kind, id) => set({ keys: get().keys.filter((k) => !(k.kind === kind && k.id === id)) }),
    }),
    {
      name: 'crypto-keys',
      storage: createPersistStorage(),
      partialize: (state) => ({ keys: state.keys }),
    },
  ),
);

const EMPTY: CryptoKeyRecord[] = [];

/** Records for an address (lower-cased compare). */
export function keysForEmail(keys: CryptoKeyRecord[], email: string): CryptoKeyRecord[] {
  const e = email.trim().toLowerCase();
  if (!e) return EMPTY;
  return keys.filter((k) => k.emails.includes(e));
}

/**
 * Did the user choose this certificate, by importing it or by trusting it
 * from a signed message? One without that came from a signed message on its
 * own: it vouches for no signature and nothing is encrypted to it.
 */
export function isChosenCertificate(record: SmimeCertRecord): boolean {
  return record.source !== 'message' || record.hasPrivate || record.trusted === true
    || useSmimeTrustStore.getState().trusted.some((r) => r.kind === 'signer' && r.fingerprint === record.fingerprint);
}

/** Is this record usable now (not expired)? */
export function isRecordCurrent(record: CryptoKeyRecord, now = Date.now()): boolean {
  if (record.kind === 'pgp') return !record.expiration || Date.parse(record.expiration) > now;
  return Date.parse(record.notAfter) > now && Date.parse(record.notBefore) <= now;
}
