// A member's own key, made on the device by "Set up encryption" (rootiest-wks
// docs/key-backup.md, "The key"): OpenPGP v4, Ed25519 with a Curve25519
// encryption subkey, one user ID per chosen address, three years and a day.
// openpgp's defaults give the rest of the profile (features MDC only; the
// secret parts protected with iterated and salted S2K, SHA-256, AES-256).

import { loadOpenPgp } from './openpgp-module';

/** A key's lifetime: three years and a day, on the key and its subkey. */
export const KEY_LIFETIME_SECONDS = 1096 * 86400;

/** Renew a key when less than this is left (180 days). */
export const RENEW_BEFORE_MS = 180 * 86400 * 1000;

export interface MemberKeyRequest {
  /** The display name for every user ID; may be empty. */
  name: string;
  /** The addresses the key is for, the default sending identity first. */
  emails: string[];
  /** The recovery phrase, normalized: it protects the secret parts. */
  passphrase: string;
  /** Creation time (tests); now by default. */
  date?: Date;
}

/** Make the key and return it armored, protected with the passphrase. */
export async function createMemberKey(req: MemberKeyRequest): Promise<string> {
  const emails = [...new Set(req.emails.map((e) => e.trim().toLowerCase()).filter((e) => e.includes('@')))];
  if (!emails.length) throw new Error('A key needs at least one address');
  if (!req.passphrase) throw new Error('A key needs a passphrase');
  const name = req.name.trim();
  const openpgp = await loadOpenPgp();
  const { privateKey } = await openpgp.generateKey({
    type: 'ecc',
    curve: 'curve25519Legacy',
    userIDs: emails.map((email) => (name ? { name, email } : { email })),
    keyExpirationTime: KEY_LIFETIME_SECONDS,
    passphrase: req.passphrase,
    date: req.date,
    format: 'armored',
  });
  return privateKey;
}
