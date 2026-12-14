// Names of keys and certificates in Settings › Encryption (#95): the first
// address and a "+N" count, as the webmail names them.
import { describe, expect, it } from 'vitest';
import { shortKeyName } from '../key-labels';
import type { CryptoKeyRecord } from '../../../stores/crypto-keys-store';

const pgp = (emails: string[], userIDs: string[] = []) => ({ kind: 'pgp', emails, userIDs, fingerprint: 'ab'.repeat(20) }) as unknown as CryptoKeyRecord;
const smime = (emails: string[], subject: string) => ({ kind: 'smime', emails, subject, fingerprint: 'cd'.repeat(32) }) as unknown as CryptoKeyRecord;

describe('shortKeyName', () => {
  it('names a key by its first address and counts the rest', () => {
    expect(shortKeyName(pgp(['a@example.org', 'b@example.org', 'c@example.org'], ['A <a@example.org>']))).toEqual({
      name: 'a@example.org', more: 2, addresses: ['a@example.org', 'b@example.org', 'c@example.org'],
    });
    expect(shortKeyName(smime(['me@example.org'], 'CN=Me'))).toMatchObject({ name: 'me@example.org', more: 0 });
  });

  it('falls back to the key\'s own name without an address', () => {
    expect(shortKeyName(smime([], 'CN=Server cert, O=Example'))).toMatchObject({ name: 'Server cert', more: 0 });
    expect(shortKeyName(pgp([], ['Just a name']))).toMatchObject({ name: 'Just a name', more: 0 });
  });
});
