// What "Set up encryption" needs besides the key itself: which addresses
// the key is for (rootiest-wks docs/key-backup.md: one key for all of a
// member's addresses, the default sending identity first), the name on it,
// and saving the backup file through the system's share sheet.

import type { Identity } from '../../api/types';
import type { PgpKeyRecord } from '../../stores/crypto-keys-store';
import { defaultSenderIdentity } from '../identity-order';
import { backupFileName } from './key-backup';

export interface SetupAddresses {
  /** Every address the member sends from, the default identity's first. */
  emails: string[];
  /** The name on the key: the default identity's display name. */
  name: string;
}

/**
 * The addresses a new key can be for, from the account's identities. A
 * catch-all identity (`*@domain`) is not an address and is left out.
 */
export function setupAddresses(
  identities: Pick<Identity, 'id' | 'email' | 'name' | 'mayDelete'>[],
  login: string | null | undefined,
  preferredId?: string,
): SetupAddresses {
  const usable = identities.filter((i) => i.email && i.email.includes('@') && !i.email.includes('*'));
  const first = defaultSenderIdentity(usable, login, preferredId);
  const ordered = first ? [first, ...usable.filter((i) => i !== first)] : usable;
  const emails = [...new Set(ordered.map((i) => i.email.trim().toLowerCase()))];
  return { emails, name: (first?.name ?? '').trim() };
}

/** Write a text file to the cache and open the share sheet, so the member can save or send it. */
export async function shareTextFile(fileName: string, text: string, mimeType: string, dialogTitle: string): Promise<void> {
  const [{ File, Paths }, Sharing] = await Promise.all([import('expo-file-system'), import('expo-sharing')]);
  const file = new File(Paths.cache, fileName);
  if (file.exists) file.delete();
  file.write(text);
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this device');
  // The file stays in the app's cache: the app it is shared to may still be
  // reading it after the sheet closes. A key backup is protected by the
  // recovery phrase, and the next one replaces older ones (shareBackup).
  await Sharing.shareAsync(file.uri, { mimeType, dialogTitle });
}

/** Remove earlier key backups from the app's cache. */
async function clearCachedBackups(): Promise<void> {
  try {
    const { Directory, File, Paths } = await import('expo-file-system');
    for (const entry of new Directory(Paths.cache).list()) {
      if (entry instanceof File && /^rootiest-key-backup-.*\.asc$/.test(entry.name)) entry.delete();
    }
  } catch {
    // best effort
  }
}

/** Save the key backup through the share sheet. */
export async function shareBackup(armored: string, dialogTitle: string): Promise<void> {
  await clearCachedBackups();
  await shareTextFile(backupFileName(), armored, 'application/pgp-keys', dialogTitle);
}

export interface PublishResult {
  email: string;
  /** Sent to the domain's key service; it replies by mail when the key is published. */
  sent: boolean;
  error?: string;
}

/**
 * Publish a new key for every address it covers whose domain takes
 * submissions (lib/crypto/key-publishing.ts): the key is mailed from each
 * address to its domain's key service, which filters it to that address.
 * Addresses on other domains are left out; one failure doesn't stop the rest.
 */
export async function publishMemberKey(
  record: Pick<PgpKeyRecord, 'emails' | 'publicKeyArmored'>,
  identities: Identity[],
): Promise<PublishResult[]> {
  const [{ publishTargets }, { sendKeySubmission }] = await Promise.all([
    import('./key-publishing'),
    import('../../api/key-submission'),
  ]);
  const targets = await publishTargets(record, identities.map((i) => i.email));
  const results: PublishResult[] = [];
  for (const target of targets) {
    const identity = identities.find((i) => i.email.trim().toLowerCase() === target.email);
    if (!identity) continue;
    try {
      await sendKeySubmission({ identity, to: target.submissionAddress, publicKeyArmored: record.publicKeyArmored });
      results.push({ email: target.email, sent: true });
    } catch (err) {
      results.push({ email: target.email, sent: false, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}

/**
 * Take the member's published key down for every address they send from
 * whose domain takes submissions: the key service's `remove` request, which
 * needs no key (for a member who lost both key and backup, rootiest-wks #10).
 */
export async function removePublishedKeys(identities: Identity[]): Promise<PublishResult[]> {
  const [{ publishTargets }, { sendKeySubmission }] = await Promise.all([
    import('./key-publishing'),
    import('../../api/key-submission'),
  ]);
  const emails = identities.map((i) => i.email.trim().toLowerCase()).filter((e) => e.includes('@') && !e.includes('*'));
  const targets = await publishTargets({ emails }, identities.map((i) => i.email));
  const results: PublishResult[] = [];
  for (const target of targets) {
    const identity = identities.find((i) => i.email.trim().toLowerCase() === target.email);
    if (!identity) continue;
    try {
      await sendKeySubmission({ identity, to: target.submissionAddress });
      results.push({ email: target.email, sent: true });
    } catch (err) {
      results.push({ email: target.email, sent: false, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}
