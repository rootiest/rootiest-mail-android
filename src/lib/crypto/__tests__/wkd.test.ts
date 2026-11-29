// Recipient keys from a Web Key Directory (rootiest #20): the hash and URLs
// the draft defines, the key cut down to the address asked for, and the
// composer's lookups (saved once found, not repeated for an address with none).
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as openpgp from 'openpgp';
import { createHash } from 'node:crypto';
import { sha1, wkdHash, wkdUrls, zbase32, lookupWkd } from '../wkd';
import { lookupKey } from '../keyserver';
import { discoverPgpKeys, needsWkdLookup, clearWkdMisses, WKD_REFRESH_MS } from '../key-discovery';
import { useCryptoKeysStore, type PgpKeyRecord } from '../../../stores/crypto-keys-store';
import { useNodeCrypto } from './helpers';

vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  setItemAsync: vi.fn(async () => {}),
  getItemAsync: vi.fn(async () => null),
  deleteItemAsync: vi.fn(async () => {}),
}));

beforeAll(() => {
  useNodeCrypto();
});

beforeEach(() => {
  useCryptoKeysStore.setState({ keys: [] });
  clearWkdMisses();
});

/** A public key with these user IDs, in binary as WKD serves it. */
async function binaryKey(emails: string[], opts: { expired?: boolean } = {}): Promise<{ bytes: Uint8Array; fingerprint: string }> {
  const { publicKey } = await openpgp.generateKey({
    type: 'ecc',
    curve: 'curve25519Legacy',
    userIDs: emails.map((email) => ({ name: 'Test', email })),
    format: 'object',
    ...(opts.expired ? { keyExpirationTime: 1, date: new Date(Date.now() - 10_000) } : {}),
  });
  return { bytes: publicKey.write(), fingerprint: publicKey.getFingerprint() };
}

/** A fetch that answers only the given URLs. */
function fakeFetch(routes: Record<string, Uint8Array | 'throw'>) {
  const calls: string[] = [];
  const impl = (async (input: string) => {
    calls.push(input);
    const body = routes[input];
    if (body === 'throw') throw new TypeError('Network request failed');
    if (!body) return new Response(null, { status: 404 });
    return new Response(body as BodyInit, { status: 200 });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe('WKD hash and URLs', () => {
  it('hashes with SHA-1', () => {
    const hex = Buffer.from(sha1(new TextEncoder().encode('abc'))).toString('hex');
    expect(hex).toBe('a9993e364706816aba3e25717850c26c9cd0d89d');
    expect(Buffer.from(sha1(new Uint8Array(0))).toString('hex')).toBe('da39a3ee5e6b4b0d3255bfef95601890afd80709');
    const long = new TextEncoder().encode('a'.repeat(1000));
    expect(Buffer.from(sha1(long)).toString('hex')).toBe(createHash('sha1').update(long).digest('hex'));
  });

  it('matches the example in the draft', () => {
    expect(wkdHash('Joe.Doe')).toBe('iy9q119eutrkn8s1mk4r39qejnbu3n5q');
    expect(zbase32(new Uint8Array([0]))).toBe('yy');
  });

  it('builds the advanced and direct URLs', () => {
    expect(wkdUrls('Joe.Doe@Example.ORG')).toEqual({
      advanced: 'https://openpgpkey.example.org/.well-known/openpgpkey/example.org/hu/iy9q119eutrkn8s1mk4r39qejnbu3n5q?l=Joe.Doe',
      direct: 'https://example.org/.well-known/openpgpkey/hu/iy9q119eutrkn8s1mk4r39qejnbu3n5q?l=Joe.Doe',
    });
    expect(wkdUrls('not-an-address')).toBeNull();
    expect(wkdUrls('a@localhost')).toBeNull();
  });
});

describe('lookupWkd', () => {
  it('keeps only the user ID of the address asked for', async () => {
    const { bytes } = await binaryKey(['zoe@example.org', 'other@example.org']);
    const urls = wkdUrls('zoe@example.org')!;
    const { impl } = fakeFetch({ [urls.advanced]: bytes });
    const [armored] = await lookupWkd('Zoe@Example.org', { fetchImpl: impl });
    const key = await openpgp.readKey({ armoredKey: armored });
    expect(key.getUserIDs()).toEqual(['Test <zoe@example.org>']);
  });

  it('falls back to the direct URL when openpgpkey.<domain> fails', async () => {
    const { bytes } = await binaryKey(['zoe@example.org']);
    const urls = wkdUrls('zoe@example.org')!;
    const { impl, calls } = fakeFetch({ [urls.advanced]: 'throw', [urls.direct]: bytes });
    expect(await lookupWkd('zoe@example.org', { fetchImpl: impl })).toHaveLength(1);
    expect(calls).toEqual([urls.advanced, urls.direct]);
  });

  it('finds nothing when the key is for another address, expired, or not there', async () => {
    const urls = wkdUrls('zoe@example.org')!;
    const other = await binaryKey(['someone@example.org']);
    expect(await lookupWkd('zoe@example.org', { fetchImpl: fakeFetch({ [urls.advanced]: other.bytes }).impl })).toEqual([]);
    const expired = await binaryKey(['zoe@example.org'], { expired: true });
    expect(await lookupWkd('zoe@example.org', { fetchImpl: fakeFetch({ [urls.advanced]: expired.bytes }).impl })).toEqual([]);
    expect(await lookupWkd('zoe@example.org', { fetchImpl: fakeFetch({}).impl })).toEqual([]);
  });

  it('is what the manual search tries first for an address', async () => {
    const { bytes, fingerprint } = await binaryKey(['zoe@example.org']);
    const urls = wkdUrls('zoe@example.org')!;
    const { impl, calls } = fakeFetch({ [urls.advanced]: bytes });
    const found = await lookupKey('zoe@example.org', { fetchImpl: impl });
    expect(found?.source).toBe('wkd');
    expect(found?.info.fingerprint).toBe(fingerprint);
    expect(calls.some((u) => u.includes('keys.openpgp.org'))).toBe(false);
  });
});

describe('discoverPgpKeys', () => {
  it('saves a key it finds and does not look up again while it is recent', async () => {
    const { bytes, fingerprint } = await binaryKey(['zoe@example.org']);
    const urls = wkdUrls('zoe@example.org')!;
    const { impl, calls } = fakeFetch({ [urls.advanced]: bytes });
    expect(await discoverPgpKeys(['Zoe@example.org'], { fetchImpl: impl })).toEqual(['zoe@example.org']);
    const saved = useCryptoKeysStore.getState().keys as PgpKeyRecord[];
    expect(saved.map((k) => [k.id, k.source, k.emails])).toEqual([[fingerprint, 'wkd', ['zoe@example.org']]]);
    expect(needsWkdLookup('zoe@example.org')).toBe(false);
    await discoverPgpKeys(['zoe@example.org'], { fetchImpl: impl });
    expect(calls).toHaveLength(1);
  });

  it('looks a found key up again after a week, and drops one the domain no longer publishes', async () => {
    const first = await binaryKey(['zoe@example.org']);
    const urls = wkdUrls('zoe@example.org')!;
    await discoverPgpKeys(['zoe@example.org'], { fetchImpl: fakeFetch({ [urls.advanced]: first.bytes }).impl });
    const later = Date.now() + WKD_REFRESH_MS + 1000;
    expect(needsWkdLookup('zoe@example.org', later)).toBe(true);
    useCryptoKeysStore.setState({
      keys: useCryptoKeysStore.getState().keys.map((k) => ({ ...k, addedAt: new Date(Date.now() - WKD_REFRESH_MS - 1000).toISOString() })),
    });
    const second = await binaryKey(['zoe@example.org']);
    await discoverPgpKeys(['zoe@example.org'], { fetchImpl: fakeFetch({ [urls.advanced]: second.bytes }).impl });
    expect(useCryptoKeysStore.getState().keys.map((k) => k.id)).toEqual([second.fingerprint]);
  });

  it('remembers an address with no key for a while', async () => {
    const { impl, calls } = fakeFetch({});
    expect(await discoverPgpKeys(['nobody@example.org'], { fetchImpl: impl })).toEqual([]);
    expect(needsWkdLookup('nobody@example.org')).toBe(false);
    await discoverPgpKeys(['nobody@example.org'], { fetchImpl: impl });
    expect(calls).toHaveLength(2); // advanced and direct, once
  });

  it('leaves an address alone when a key came from elsewhere', async () => {
    const { bytes } = await binaryKey(['zoe@example.org']);
    useCryptoKeysStore.setState({
      keys: [{
        kind: 'pgp', id: 'abc', fingerprint: 'ABC', keyID: 'abc', emails: ['zoe@example.org'], userIDs: [], created: new Date().toISOString(),
        expiration: null, algorithm: 'x', publicKeyArmored: '', hasPrivate: false, source: 'import', addedAt: new Date(0).toISOString(),
      }],
    });
    const urls = wkdUrls('zoe@example.org')!;
    const { impl, calls } = fakeFetch({ [urls.advanced]: bytes });
    await discoverPgpKeys(['zoe@example.org'], { fetchImpl: impl });
    expect(calls).toHaveLength(0);
  });
});
