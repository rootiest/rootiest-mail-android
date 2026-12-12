// OpenPGP or S/MIME per message (#88), the webmail's rules
// (rootiest-encryption-plugin test/format.test.mjs).
import { describe, expect, it } from 'vitest';
import { chooseFormat, coversAll, signWithOf, type FormatInput } from '../secure-format';

const A = 'ann@example.org';
const B = 'bob@example.net';

type Over = Partial<Omit<FormatInput, 'pgp' | 'smime'>> & { pgp?: Partial<FormatInput['pgp']>; smime?: Partial<FormatInput['smime']> };

/** A message to Ann and Bob from a sender with both formats; `over` changes what differs. */
function input(over: Over = {}): FormatInput {
  return {
    encrypt: false,
    encryptChosen: false,
    sign: false,
    signWith: 'smime',
    recipients: [A, B],
    storedEncrypted: false,
    ...over,
    pgp: { ownKey: true, keyed: [], ...over.pgp },
    smime: { signer: true, opener: true, certified: [], ...over.smime },
  };
}

describe('encrypting', () => {
  it('uses OpenPGP when everyone has a PGP key', () => {
    expect(chooseFormat(input({ encrypt: true, pgp: { keyed: [A, B] }, smime: { certified: [A, B] } }))).toBe('pgp');
  });

  it('uses S/MIME when everyone has a certificate but not a PGP key', () => {
    expect(chooseFormat(input({ encrypt: true, pgp: { keyed: [A] }, smime: { certified: [A, B] } }))).toBe('smime');
    expect(chooseFormat(input({ encrypt: true, pgp: { ownKey: false, keyed: [A, B] }, smime: { certified: [A, B] } }))).toBe('smime');
  });

  it('needs the sender\'s own certificate that opens mail for S/MIME', () => {
    expect(chooseFormat(input({ encrypt: true, smime: { opener: false, certified: [A, B] } }))).toBe('pgp');
  });

  it('matches addresses in any case', () => {
    expect(chooseFormat(input({ encrypt: true, pgp: { keyed: ['ANN@example.org', 'Bob@Example.net'] } }))).toBe('pgp');
  });

  it('stays OpenPGP when chosen by hand and neither covers everyone', () => {
    expect(chooseFormat(input({ encrypt: true, encryptChosen: true, pgp: { keyed: [A] }, smime: { certified: [B] } }))).toBe('pgp');
  });

  it('goes to S/MIME when chosen by hand without a PGP key', () => {
    expect(chooseFormat(input({ encrypt: true, encryptChosen: true, pgp: { ownKey: false }, smime: { certified: [B] } }))).toBe('smime');
    expect(chooseFormat(input({ encrypt: true, encryptChosen: true, pgp: { ownKey: false }, smime: { opener: false } }))).toBe('pgp');
  });

  it('signs as Sign with says when automatic encryption covers no one', () => {
    const partly: Over = { encrypt: true, pgp: { keyed: [A] }, smime: { certified: [B] } };
    expect(chooseFormat(input({ ...partly, sign: true }))).toBe('smime');
    expect(chooseFormat(input({ ...partly, sign: true, signWith: 'pgp' }))).toBe('pgp');
  });
});

describe('signing only', () => {
  it('uses S/MIME by default and OpenPGP when chosen', () => {
    expect(chooseFormat(input({ sign: true }))).toBe('smime');
    expect(chooseFormat(input({ sign: true, signWith: 'pgp' }))).toBe('pgp');
  });

  it('uses the format the sender has a key for', () => {
    expect(chooseFormat(input({ sign: true, signWith: 'pgp', pgp: { ownKey: false } }))).toBe('smime');
    expect(chooseFormat(input({ sign: true, smime: { signer: false } }))).toBe('pgp');
  });

  it('stays OpenPGP while every draft is kept encrypted', () => {
    expect(chooseFormat(input({ sign: true, storedEncrypted: true }))).toBe('pgp');
  });
});

describe('helpers', () => {
  it('never counts no recipients as everyone covered', () => {
    expect(coversAll([], [A])).toBe(false);
    expect(chooseFormat(input({ encrypt: true, recipients: [], pgp: { ownKey: false } }))).toBe('pgp');
  });

  it('defaults Sign with to S/MIME', () => {
    expect(signWithOf(undefined)).toBe('smime');
    expect(signWithOf('openpgp')).toBe('smime');
    expect(signWithOf('pgp')).toBe('pgp');
  });
});
