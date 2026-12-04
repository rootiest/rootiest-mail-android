// The keys encrypted drafts use (rootiest/rootiest-wks#18): drafts are
// encrypted to the member's current key, else to the own key for the From
// address; any own key (current or replaced) opens them.

import type * as OpenPgp from 'openpgp';
import { useSettingsStore } from '../../stores/settings-store';
import type { PgpKeyRecord } from '../../stores/crypto-keys-store';
import { currentRecoveryKey, ownKeyFor, ownKeys, unlockedPgpKeys } from './keyring';
import { encryptionKeyIds } from './encrypted-drafts';
import type { SealerKeys } from './draft-sealer';

const idsCache = new Map<string, string[]>();

async function idsOf(armored: string): Promise<string[]> {
  let ids = idsCache.get(armored);
  if (!ids) {
    ids = await encryptionKeyIds(armored).catch(() => []);
    idsCache.set(armored, ids);
  }
  return ids;
}

/** The own key drafts from `fromEmail` are encrypted to, if any. */
export function draftKeyRecord(fromEmail?: string): PgpKeyRecord | undefined {
  const current = currentRecoveryKey();
  if (current) return current;
  const own = fromEmail ? ownKeyFor('pgp', fromEmail) : undefined;
  return own?.kind === 'pgp' ? own : undefined;
}

/** Encryption subkey IDs of every own PGP key. */
export async function ownEncryptionKeyIds(): Promise<string[]> {
  const keys = ownKeys('pgp') as PgpKeyRecord[];
  return (await Promise.all(keys.map((k) => idsOf(k.publicKeyArmored)))).flat();
}

/** What a DraftSealer needs to encrypt a draft from `fromEmail`, or null without a key. */
export async function sealerKeys(fromEmail?: string): Promise<SealerKeys | null> {
  const record = draftKeyRecord(fromEmail);
  if (!record) return null;
  return { publicKey: record.publicKeyArmored, ownKeyIds: await ownEncryptionKeyIds() };
}

/** The own private keys unlocked now. */
export function draftDecryptionKeys(): OpenPgp.PrivateKey[] {
  return unlockedPgpKeys();
}

/** "Encrypt all drafts and attachments" (Settings › Encryption › Drafts). */
export function encryptAllDrafts(): boolean {
  return useSettingsStore.getState().encryptAllDrafts === true;
}
