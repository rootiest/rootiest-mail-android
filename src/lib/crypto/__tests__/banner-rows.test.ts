// What the reader's banner says for each PGP / S/MIME outcome (#58).
import { describe, expect, it } from 'vitest';
import { canTrustSigner, commonName, offeredKeyRow, secureBannerRows } from '../banner-rows';

const t = (_k: string, fallback: string, vars?: Record<string, string | number>) =>
  fallback.replace(/\{(\w+)\}/g, (_, name: string) => String(vars?.[name] ?? ''));

describe('secureBannerRows', () => {
  it('decrypted and validly signed', () => {
    expect(secureBannerRows({ kind: 'pgp', encrypted: true, decrypted: true, signature: 'valid', signerEmail: 'a@example.org' }, t)).toEqual([
      { key: 'dec', tone: 'ok', text: 'Decrypted (OpenPGP)' },
      { key: 'sig', tone: 'ok', text: 'Valid signature (OpenPGP) from a@example.org' },
    ]);
  });

  it('locked, unsupported, no key, failed', () => {
    const base = { kind: 'smime' as const, encrypted: true, decrypted: false, signature: 'none' as const };
    expect(secureBannerRows({ ...base, lockedKeyIds: ['x'] }, t)[0]).toMatchObject({ key: 'locked', tone: 'warn' });
    expect(secureBannerRows({ ...base, unsupportedAlgorithm: 'RC2-CBC' }, t)[0].text).toBe('Encrypted with RC2-CBC, which the app cannot decrypt.');
    expect(secureBannerRows({ ...base, noKey: true }, t)[0]).toMatchObject({ key: 'nokey', tone: 'error' });
    expect(secureBannerRows({ ...base, error: 'boom' }, t)[0].text).toBe('Could not decrypt: boom');
  });

  it('warns about a signer who is not the sender, a self-signed certificate, an invalid or unknown signature', () => {
    const rows = secureBannerRows({ kind: 'smime', encrypted: false, decrypted: false, signature: 'valid', signerEmail: 's@example.org', signerMismatch: true, selfSigned: true }, t);
    expect(rows.map((r) => [r.key, r.tone])).toEqual([['sig', 'warn'], ['mismatch', 'warn'], ['self', 'muted']]);
    expect(rows[0].text).toBe('Signature matches, signer not verified');
    expect(secureBannerRows({ kind: 'pgp', encrypted: false, decrypted: false, signature: 'invalid', error: 'bad' }, t)[0].text).toBe('Invalid signature (OpenPGP): bad');
    expect(secureBannerRows({ kind: 'pgp', encrypted: false, decrypted: false, signature: 'unknown' }, t)[0].tone).toBe('warn');
    expect(secureBannerRows({ kind: 'pgp', encrypted: false, decrypted: false, signature: 'none' }, t)).toEqual([]);
  });
});

describe('S/MIME trust rows', () => {
  const base = { kind: 'smime' as const, encrypted: false, decrypted: false, signature: 'valid' as const, signerEmail: 's@example.org' };

  it('say who vouches for a verified signer', () => {
    expect(secureBannerRows({ ...base, signerVerified: true, trustedVia: 'issuer', trustAnchor: 'O=Rootiest, CN=Rootiest S/MIME Root', trustReasons: [] }, t)).toEqual([
      { key: 'sig', tone: 'ok', text: 'Valid signature (S/MIME) from s@example.org' },
      { key: 'trust', tone: 'ok', text: 'Issued under Rootiest S/MIME Root, a trusted issuer' },
    ]);
  });

  it('warn about a signer not verified, with each reason', () => {
    const rows = secureBannerRows({ ...base, signerVerified: false, trustReasons: ['issuer', 'constraints', 'limit', 'usage', 'digest', 'weakKey', 'from'] }, t);
    expect(rows.map((r) => [r.key, r.tone])).toEqual([
      ['sig', 'warn'], ['mismatch', 'warn'], ['trust', 'warn'], ['constraints', 'warn'], ['limit', 'warn'], ['usage', 'warn'], ['digest', 'warn'], ['weakKey', 'warn'],
    ]);
    expect(rows[0].text).toBe('Signature matches, signer not verified');
    expect(rows[2].text).toBe('Issuer not verified: no trusted issuer vouches for this certificate');
  });

  it('offer to trust the certificate only when nobody vouching is all that is missing', () => {
    const cert = { signerCertificate: new Uint8Array([1]), signerFingerprint: 'aa:bb' };
    expect(canTrustSigner({ ...base, ...cert, signerVerified: false, trustReasons: ['self'] })).toBe(true);
    expect(canTrustSigner({ ...base, ...cert, signerVerified: false, trustReasons: ['issuer', 'constraints'] })).toBe(false);
    expect(canTrustSigner({ ...base, ...cert, signerVerified: false, trustReasons: ['issuer', 'from'] })).toBe(false);
    expect(canTrustSigner({ ...base, ...cert, signerVerified: true, trustedVia: 'issuer', trustReasons: [] })).toBe(false);
    expect(canTrustSigner({ ...base, signerVerified: false, trustReasons: ['self'] })).toBe(false);
  });

  it('name an issuer by its common name', () => {
    expect(commonName('O=Rootiest, CN=Rootiest S/MIME Root')).toBe('Rootiest S/MIME Root');
    expect(commonName('O=Corp')).toBe('O=Corp');
  });
});

it('warns when a valid signature names no address', () => {
  for (const signer of [{ kind: 'pgp' as const }, { kind: 'smime' as const, signerVerified: true }]) {
    const rows = secureBannerRows({ ...signer, encrypted: false, decrypted: false, signature: 'valid', signerUnnamed: true }, t);
    expect(rows.map((r) => [r.key, r.tone])).toEqual([['sig', 'warn'], ['unnamed', 'warn']]);
  }
});

it('warns when the signature covers only a part of the message', () => {
  const rows = secureBannerRows({ kind: 'pgp', encrypted: false, decrypted: false, signature: 'valid', signerEmail: 'a@example.org', partlySigned: true }, t);
  expect(rows.map((r) => [r.key, r.tone])).toEqual([['sig', 'warn'], ['partly', 'warn']]);
});

describe('an S/MIME signature', () => {
  const status = { kind: 'smime' as const, encrypted: false, decrypted: false, signature: 'valid' as const, signerEmail: 'a@example.org' };

  it('reads as valid only when the user trusts the certificate', () => {
    expect(secureBannerRows({ ...status, signerVerified: true, selfSigned: true }, t)).toEqual([
      { key: 'sig', tone: 'ok', text: 'Valid signature (S/MIME) from a@example.org' },
    ]);
    expect(secureBannerRows({ ...status, signerVerified: true, certExpired: true }, t).map((r) => [r.key, r.tone])).toEqual([['sig', 'ok'], ['expired', 'muted']]);
    expect(secureBannerRows(status, t)).toEqual([{ key: 'sig', tone: 'warn', text: 'Signature matches, signer not verified' }]);
  });
});

describe('offeredKeyRow', () => {
  const offer = { armored: 'k', fingerprint: 'abcd1234abcd1234abcd1234abcd1234abcd1234', email: 'a@example.org' };

  it('offers to save the key for the sender, with its fingerprint', () => {
    expect(offeredKeyRow(offer, [], t)).toEqual({
      key: 'offer',
      tone: 'muted',
      text: 'The message contains a public key for a@example.org. Fingerprint: ABCD 1234 ABCD 1234 ABCD 1234 ABCD 1234 ABCD 1234',
      action: 'Save key for a@example.org',
    });
  });

  it('offers nothing without a key, or once that key is stored', () => {
    expect(offeredKeyRow(undefined, [], t)).toBeNull();
    expect(offeredKeyRow(offer, [{ kind: 'pgp', id: offer.fingerprint }], t)).toBeNull();
    expect(offeredKeyRow(offer, [{ kind: 'smime', id: offer.fingerprint }], t)).not.toBeNull();
  });
});
