// Banner rows for a PGP / S/MIME status (#58).
import type { OfferedPgpKey, SecureStatus } from './secure-message';
import { formatFingerprint } from './key-labels';

export type BannerTone = 'ok' | 'warn' | 'error' | 'muted';
type Translate = (key: string, fallback: string, vars?: Record<string, string | number>) => string;

export interface BannerRow {
  key: string;
  tone: BannerTone;
  text: string;
}

/**
 * The banner rows for a PGP / S/MIME status, as the plugins' email-banner
 * slots show them (repos/plugins/bulwark-gpg/src/index.js EmailBanner,
 * repos/plugins/smime/src/ui.js bannerRows).
 */
export function secureBannerRows(status: SecureStatus, t: Translate): BannerRow[] {
  const rows: BannerRow[] = [];
  const signerRows = (notFrom: boolean) => {
    if (status.signerMismatch || (notFrom && !status.signerUnnamed)) rows.push({ key: 'mismatch', tone: 'warn', text: t('encryption.banner.signer_mismatch', 'The signer is not the sender shown in From.') });
    if (status.signerUnnamed) rows.push({ key: 'unnamed', tone: 'warn', text: t('encryption.banner.signer_unnamed', 'The signer’s key or certificate has no email address, so it can’t be matched to the sender shown in From.') });
    if (status.partlySigned) rows.push({ key: 'partly', tone: 'warn', text: t('encryption.banner.partly_signed', 'Part of this message is signed; the signature does not cover the whole message') });
    if (status.certExpired) rows.push({ key: 'expired', tone: 'muted', text: t('encryption.banner.cert_expired', 'The certificate has expired since the message arrived.') });
  };
  const kind = status.kind === 'pgp' ? 'OpenPGP' : 'S/MIME';
  if (status.encrypted) {
    if (status.decrypted) rows.push({ key: 'dec', tone: 'ok', text: t('encryption.banner.decrypted', 'Decrypted ({kind})', { kind }) });
    else if (status.lockedKeyIds?.length) rows.push({ key: 'locked', tone: 'warn', text: t('encryption.banner.locked', 'Encrypted ({kind}). Unlock your key to read it.', { kind }) });
    else if (status.unsupportedAlgorithm) rows.push({ key: 'alg', tone: 'error', text: t('encryption.banner.unsupported', 'Encrypted with {algorithm}, which the app cannot decrypt.', { algorithm: status.unsupportedAlgorithm }) });
    else if (status.noKey) rows.push({ key: 'nokey', tone: 'error', text: t('encryption.banner.no_key', 'Encrypted ({kind}) to a key that is not on this device.', { kind }) });
    else rows.push({ key: 'fail', tone: 'error', text: t('encryption.banner.failed', 'Could not decrypt: {reason}', { reason: status.error ?? '' }) });
  }
  if (status.signature === 'valid') {
    // S/MIME: the signature matches, but nobody the member trusts vouches for
    // the signer, or the certificate doesn't fit this mail (smime/trust.ts).
    const unverified = status.kind === 'smime' && !status.signerVerified;
    rows.push({
      key: 'sig',
      tone: unverified || status.signerMismatch || status.signerUnnamed || status.partlySigned ? 'warn' : 'ok',
      text: unverified
        ? t('encryption.banner.unverified', 'Signature matches, signer not verified')
        : status.signerEmail
        ? t('encryption.banner.signed_by', 'Valid signature ({kind}) from {signer}', { kind, signer: status.signerEmail })
        : t('encryption.banner.signed', 'Valid signature ({kind})', { kind }),
    });
    const reasons = status.trustReasons ?? [];
    signerRows(unverified && reasons.includes('from'));
    if (status.kind === 'smime' && status.trustReasons) rows.push(...trustRows(status, reasons, t));
    else if (status.selfSigned && unverified) rows.push({ key: 'self', tone: 'muted', text: t('encryption.banner.self_signed', 'The certificate is self-signed, not issued by a known authority.') });
  } else if (status.signature === 'invalid') {
    rows.push({
      key: 'sig',
      tone: 'error',
      text: status.error
        ? t('encryption.banner.invalid_reason', 'Invalid signature ({kind}): {reason}', { kind, reason: status.error })
        : t('encryption.banner.invalid', 'Invalid signature ({kind})', { kind }),
    });
  } else if (status.signature === 'unknown') {
    rows.push({ key: 'sig', tone: 'warn', text: t('encryption.banner.unknown_key', 'Signed ({kind}) with a key you have not imported.', { kind }) });
  }
  return rows;
}

/** Who vouches for an S/MIME signer, and what kept one from it (the plugin's signature details, src/smime/ui.js). */
function trustRows(status: SecureStatus, reasons: string[], t: Translate): BannerRow[] {
  const rows: BannerRow[] = [];
  if (status.trustedVia === 'issuer') {
    rows.push({ key: 'trust', tone: 'ok', text: t('encryption.banner.issuer_trusted', 'Issued under {issuer}, a trusted issuer', { issuer: commonName(status.trustAnchor ?? '') }) });
  } else if (status.trustedVia === 'signer') {
    rows.push({ key: 'trust', tone: 'ok', text: t('encryption.banner.signer_trusted', 'You trust this certificate') });
  } else if (status.selfSigned || reasons.includes('self')) {
    rows.push({ key: 'trust', tone: 'warn', text: t('encryption.banner.self_signed', 'The certificate is self-signed, not issued by a known authority.') });
  } else {
    rows.push({ key: 'trust', tone: 'warn', text: t('encryption.banner.issuer_untrusted', 'Issuer not verified: no trusted issuer vouches for this certificate') });
  }
  if (reasons.includes('constraints')) rows.push({ key: 'constraints', tone: 'warn', text: t('encryption.banner.name_constraints', 'A certificate authority on the way limits which addresses it may vouch for (name constraints), and this certificate falls outside them, or they are of a kind the app can\'t check. So that authority doesn\'t count.') });
  if (reasons.includes('limit')) rows.push({ key: 'limit', tone: 'warn', text: t('encryption.banner.path_limit', 'The message carries more certificates than the app checks, so no path to a trusted issuer was found.') });
  if (reasons.includes('usage')) rows.push({ key: 'usage', tone: 'warn', text: t('encryption.banner.usage', 'The certificate is not meant for signing mail') });
  if (reasons.includes('digest')) rows.push({ key: 'digest', tone: 'warn', text: t('encryption.banner.weak_digest', 'Signed with a weak hash algorithm (SHA-1 or MD5)') });
  if (reasons.includes('weakKey')) rows.push({ key: 'weakKey', tone: 'warn', text: t('encryption.banner.weak_key', 'A key in the certificate chain is too short (RSA under 2048 bits, or an elliptic curve under 256 bits)') });
  return rows;
}

/** The CN of a subject ("O=Rootiest, CN=Rootiest S/MIME Root"), or the whole subject without one. */
export function commonName(subject: string): string {
  return /(?:^|,\s*)CN=([^,]+)/.exec(subject)?.[1]?.trim() || subject;
}

/**
 * Whether the banner offers "Trust this certificate": the signature is
 * intact and the only thing missing is someone vouching for the
 * certificate. Trusting it would not help with another From address, a
 * usage or a weak digest, so it isn't offered then (plugin ui.js canTrust).
 */
export function canTrustSigner(status: SecureStatus): boolean {
  const reasons = status.trustReasons;
  return status.kind === 'smime' && status.signature === 'valid' && status.signerVerified === false && status.trustedVia !== 'signer'
    && Array.isArray(reasons) && reasons.length > 0 && reasons.every((r) => r === 'issuer' || r === 'self')
    && !!status.signerFingerprint && !!status.signerCertificate;
}

/**
 * The row that offers to save the public key a message carries for its
 * From address, with its fingerprint to compare, and the label of the save
 * button. Null without an offer, or once a key with that fingerprint is
 * stored.
 */
export function offeredKeyRow(
  offer: OfferedPgpKey | undefined,
  stored: ReadonlyArray<{ kind: string; id: string }>,
  t: Translate,
): (BannerRow & { action: string }) | null {
  if (!offer) return null;
  if (stored.some((k) => k.kind === 'pgp' && k.id === offer.fingerprint)) return null;
  return {
    key: 'offer',
    tone: 'muted',
    text: t('encryption.banner.key_offered', 'The message contains a public key for {email}. Fingerprint: {fingerprint}', {
      email: offer.email,
      fingerprint: formatFingerprint(offer.fingerprint),
    }),
    action: t('encryption.banner.save_key', 'Save key for {email}', { email: offer.email }),
  };
}

