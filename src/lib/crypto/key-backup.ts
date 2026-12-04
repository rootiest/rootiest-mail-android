// The key backup file (rootiest-wks docs/key-backup.md, "The backup file"):
// every private key the member has, the current one first, in one armored
// private-key block, every secret part protected with the recovery phrase.
// It opens in any OpenPGP client: the passphrase is the recovery phrase.
// Nothing else goes in it, above all no revocation certificate, which would
// revoke the key wherever the file is imported.

import type * as OpenPgp from 'openpgp';
import { loadOpenPgp } from './openpgp-module';

export const BACKUP_COMMENT = 'Rootiest key backup: import with your recovery phrase as the passphrase';

/** Does the file say it is a key backup? Other mail apps may drop the comment, so a backup may not. */
export function isMarkedBackup(text: string): boolean {
  return text.includes('Rootiest key backup');
}

/** The file name for a backup made on `date`. */
export function backupFileName(date = new Date()): string {
  return `rootiest-key-backup-${date.toISOString().slice(0, 10)}.asc`;
}

/** The file is not a key backup: not one private-key block, or a key in it is unprotected. */
export class KeyBackupFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KeyBackupFormatError';
  }
}

/** The recovery phrase does not open the backup. */
export class KeyBackupPhraseError extends Error {
  constructor() {
    super('The recovery phrase does not open this backup');
    this.name = 'KeyBackupPhraseError';
  }
}

export interface BackupKey {
  /** The key, armored and still protected with the phrase. */
  armored: string;
  fingerprint: string;
  revoked: boolean;
}

function isProtected(key: OpenPgp.PrivateKey): boolean {
  // True when no secret part, of the primary key or any subkey, is in the clear.
  return !key.isDecrypted();
}

/**
 * Build the backup from the member's private keys, each armored and
 * protected with the recovery phrase, the current key first. The armor has
 * the checksum line, which GnuPG 2.4.7 needs.
 */
export async function buildBackup(armoredKeys: string[]): Promise<string> {
  if (!armoredKeys.length) throw new KeyBackupFormatError('There is no key to back up');
  const openpgp = await loadOpenPgp();
  const parts: Uint8Array[] = [];
  for (const armored of armoredKeys) {
    const key = await openpgp.readPrivateKey({ armoredKey: armored });
    if (!isProtected(key)) throw new KeyBackupFormatError('A key to back up is not protected');
    parts.push(key.write());
  }
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return openpgp.armor(openpgp.enums.armor.privateKey, bytes, undefined, undefined, BACKUP_COMMENT, true);
}

/**
 * Open a backup with the recovery phrase. Checks the file first (one
 * private-key block, every key protected), then that the phrase opens every
 * key. Returns the keys as they were, still protected, in file order.
 */
export async function readBackup(text: string, phrase: string): Promise<BackupKey[]> {
  const blocks = text.match(/-----BEGIN PGP [A-Z ]+-----/g) ?? [];
  if (blocks.length !== 1 || blocks[0] !== '-----BEGIN PGP PRIVATE KEY BLOCK-----') {
    throw new KeyBackupFormatError('A key backup holds exactly one private key block');
  }
  const openpgp = await loadOpenPgp();
  let keys: OpenPgp.PrivateKey[];
  try {
    keys = await openpgp.readPrivateKeys({ armoredKeys: text });
  } catch {
    throw new KeyBackupFormatError('The file is not a readable key backup');
  }
  if (!keys.length) throw new KeyBackupFormatError('The backup holds no key');
  const out: BackupKey[] = [];
  for (const key of keys) {
    if (!isProtected(key)) throw new KeyBackupFormatError('A key in the backup is not protected');
    try {
      await openpgp.decryptKey({ privateKey: key, passphrase: phrase });
    } catch {
      throw new KeyBackupPhraseError();
    }
    out.push({ armored: key.armor(), fingerprint: key.getFingerprint().toLowerCase(), revoked: await key.isRevoked() });
  }
  return out;
}
