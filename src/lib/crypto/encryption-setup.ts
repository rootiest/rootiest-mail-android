// What "Set up encryption" needs besides the key itself: which addresses
// the key is for (rootiest-wks docs/key-backup.md: one key for all of a
// member's addresses, the default sending identity first), the name on it,
// and saving the backup file through the system's share sheet.

import type { Identity } from '../../api/types';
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
