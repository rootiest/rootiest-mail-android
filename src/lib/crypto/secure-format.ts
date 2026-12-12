// OpenPGP or S/MIME: which of the two sends a message (#88), by the same
// rules as the webmail's Encryption plugin (rootiest-encryption-plugin
// src/rootiest/format.ts), so a message goes out the same way from either.
//
// - Encrypting: OpenPGP when the sender has a PGP key and every recipient
//   has one too. Otherwise S/MIME when the sender has a certificate that
//   opens mail and every recipient has a certificate; S/MIME mail is signed
//   as well when the sender's certificate can sign.
// - Encryption turned on by hand with neither covering everyone: OpenPGP,
//   unless the sender has no PGP key but a certificate.
// - Not encrypting (or "Encrypt automatically" finding no way to encrypt for
//   everyone): a signature goes out as "Sign with" says (S/MIME unless the
//   member chose OpenPGP), with the other format when the sender has only
//   that one. While every draft is kept encrypted with OpenPGP, signed mail
//   stays OpenPGP.

import type { SecureMode } from './secure-send';

export type SignWith = SecureMode;

export const DEFAULT_SIGN_WITH: SignWith = 'smime';

export interface FormatInput {
  /** Encryption is on. */
  encrypt: boolean;
  /** It was turned on by hand, not by "Encrypt automatically". */
  encryptChosen: boolean;
  /** Signing is on. */
  sign: boolean;
  /** Settings → Encryption → Sign with. */
  signWith: SignWith;
  /** Every recipient (To, Cc and Bcc). */
  recipients: string[];
  /** Settings → Encryption → Encrypt all drafts and attachments. */
  storedEncrypted: boolean;
  pgp: {
    /** The sender has a PGP key of their own for the From address. */
    ownKey: boolean;
    /** Recipients with a PGP key. */
    keyed: string[];
  };
  smime: {
    /** The sender has a certificate for the From address that signs. */
    signer: boolean;
    /** The sender has a certificate for the From address that opens mail. */
    opener: boolean;
    /** Recipients with a certificate to encrypt to. */
    certified: string[];
  };
}

/** Does `covered` hold every one of `recipients` (and is there one)? */
export function coversAll(recipients: string[], covered: Iterable<string>): boolean {
  const have = new Set([...covered].map((e) => e.trim().toLowerCase()));
  const all = recipients.map((e) => e.trim().toLowerCase()).filter(Boolean);
  return all.length > 0 && all.every((e) => have.has(e));
}

/** Which format sends the message. */
export function chooseFormat(input: FormatInput): SecureMode {
  const { pgp, smime } = input;
  if (input.encrypt) {
    if (pgp.ownKey && coversAll(input.recipients, pgp.keyed)) return 'pgp';
    if (smime.opener && coversAll(input.recipients, smime.certified)) return 'smime';
    if (input.encryptChosen) return !pgp.ownKey && smime.opener ? 'smime' : 'pgp';
    // "Encrypt automatically" found no way: the message goes out in clear.
  }
  if (input.sign && smime.signer && !input.storedEncrypted && (input.signWith === 'smime' || !pgp.ownKey)) return 'smime';
  return 'pgp';
}

/** A stored "Sign with", the default when there is none or it is unknown. */
export function signWithOf(value: unknown): SignWith {
  return value === 'pgp' || value === 'smime' ? value : DEFAULT_SIGN_WITH;
}
