// Protect a private key with a passphrase so GnuPG can open it (#56).
//
// gpg-agent stores an imported key's OpenPGP protection in its extended key
// format, with the S2K salt and the IV as quoted strings when their bytes
// allow it. A space byte (0x20) at a line break there is dropped, which
// leaves the salt or the IV a byte short: the agent then decrypts to garbage
// and reports "Bad passphrase" for the right one. openpgp reads such a key
// fine, so only GnuPG users would notice, and only after importing a backup.
//
// Salt and IV are random, so the way round it is to protect the key again
// until neither has a 0x20 byte in it. A packet has one about 9% of the
// time, so a key with one subkey needs a second pass about one time in six.

import type * as OpenPgp from 'openpgp';
import { loadOpenPgp } from './openpgp-module';

/** The salt byte GnuPG can drop: a space. */
const SPACE = 0x20;

/** Give up after this many passes; the chance of reaching it is about 1 in 10^12. */
const MAX_PASSES = 16;

type SecretPacket = { s2k?: { salt?: Uint8Array | null } | null; iv?: Uint8Array | null };

/** Does any secret key packet in `key` have a salt or an IV GnuPG may mangle? */
export function hasGnupgUnsafeBytes(key: OpenPgp.PrivateKey): boolean {
  const packets = [key.keyPacket, ...key.subkeys.map((s) => s.keyPacket)] as unknown as SecretPacket[];
  return packets.some((p) => !!p.s2k?.salt?.includes(SPACE) || !!p.iv?.includes(SPACE));
}

/**
 * Protect an unlocked key with `passphrase`, with salts and IVs GnuPG keeps intact.
 * `unlocked` is left as it is; the protected copy is returned.
 */
export async function protectForGnupg(unlocked: OpenPgp.PrivateKey, passphrase: string): Promise<OpenPgp.PrivateKey> {
  const openpgp = await loadOpenPgp();
  for (let pass = 1; ; pass++) {
    const protectedKey = await openpgp.encryptKey({ privateKey: unlocked, passphrase });
    if (!hasGnupgUnsafeBytes(protectedKey) || pass >= MAX_PASSES) return protectedKey;
  }
}
