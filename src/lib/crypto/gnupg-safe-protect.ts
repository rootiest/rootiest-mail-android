// Protect a private key with a passphrase so GnuPG can open it (#56).
//
// gpg-agent stores an imported key's OpenPGP protection in its extended key
// format, with the S2K salt as a quoted string. A space byte (0x20) in the
// salt can be dropped there (seen after a "(" or ")" byte), which leaves a
// 7-byte salt: the agent then derives a different key and reports "Bad
// passphrase" for the right one. openpgp reads such a key fine, so only
// GnuPG users would notice, and only after importing a backup.
//
// The salt is random, so the way round it is to protect the key again until
// no salt has a 0x20 byte in it. Each packet's salt has one about 3% of the
// time, so a second pass is rare and a third almost never happens.

import type * as OpenPgp from 'openpgp';
import { loadOpenPgp } from './openpgp-module';

/** The salt byte GnuPG can drop: a space. */
const SPACE = 0x20;

/** Give up after this many passes; the chance of reaching it is about 1 in 10^12. */
const MAX_PASSES = 8;

type SecretPacket = { s2k?: { salt?: Uint8Array | null } | null };

/** Does any secret key packet in `key` have a salt GnuPG may mangle? */
export function hasGnupgUnsafeSalt(key: OpenPgp.PrivateKey): boolean {
  const packets = [key.keyPacket, ...key.subkeys.map((s) => s.keyPacket)] as unknown as SecretPacket[];
  return packets.some((p) => !!p.s2k?.salt && p.s2k.salt.includes(SPACE));
}

/**
 * Protect an unlocked key with `passphrase`, with salts GnuPG keeps intact.
 * `unlocked` is left as it is; the protected copy is returned.
 */
export async function protectForGnupg(unlocked: OpenPgp.PrivateKey, passphrase: string): Promise<OpenPgp.PrivateKey> {
  const openpgp = await loadOpenPgp();
  for (let pass = 1; ; pass++) {
    const protectedKey = await openpgp.encryptKey({ privateKey: unlocked, passphrase });
    if (!hasGnupgUnsafeSalt(protectedKey) || pass >= MAX_PASSES) return protectedKey;
  }
}
