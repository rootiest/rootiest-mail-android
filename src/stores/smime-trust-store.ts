// The S/MIME issuers and signer certificates the member trusts themselves
// (lib/crypto/smime-trusted.ts). The webmail's Encryption plugin keeps the
// same list in its `trusted` store (src/smime/key-storage.js): kind 'issuer'
// is a trusted issuer with its certificate, kind 'signer' a single trusted
// signer certificate, kept by fingerprint. Issuers the app trusts by itself
// (smime/builtin-issuers.ts) are not stored here.
//
// Public material only, in AsyncStorage, per device like the key list.

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { createPersistStorage } from './persist-storage';

export interface TrustedSmimeRecord {
  kind: 'issuer' | 'signer';
  /** SHA-256 fingerprint of the certificate, colon-separated lower-case hex (the id within its kind). */
  fingerprint: string;
  /** Base64 DER; an issuer's, which paths are built to. */
  certificate?: string;
  subject: string;
  issuer: string;
  notBefore: string;
  notAfter: string;
  /** A trusted signer's addresses, lower case. */
  emails?: string[];
  addedAt: string;
}

interface SmimeTrustState {
  trusted: TrustedSmimeRecord[];
  /** Add, or replace the record of the same kind and fingerprint. */
  save: (record: TrustedSmimeRecord) => void;
  remove: (kind: TrustedSmimeRecord['kind'], fingerprint: string) => void;
}

const same = (a: Pick<TrustedSmimeRecord, 'kind' | 'fingerprint'>, b: Pick<TrustedSmimeRecord, 'kind' | 'fingerprint'>) =>
  a.kind === b.kind && a.fingerprint.toLowerCase() === b.fingerprint.toLowerCase();

export const useSmimeTrustStore = create<SmimeTrustState>()(
  persist(
    (set, get) => ({
      trusted: [],
      save: (record) => set({ trusted: [...get().trusted.filter((r) => !same(r, record)), record] }),
      remove: (kind, fingerprint) => set({ trusted: get().trusted.filter((r) => !same(r, { kind, fingerprint })) }),
    }),
    {
      name: 'smime-trust',
      storage: createPersistStorage(),
      partialize: (state) => ({ trusted: state.trusted }),
    },
  ),
);
