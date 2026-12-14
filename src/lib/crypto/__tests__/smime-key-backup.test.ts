// S/MIME keys in the server copy of the key backup
// (lib/crypto/smime-key-backup.ts; rootiest-wks docs/key-backup.md, "S/MIME
// keys"): an entry is made only with the recovery phrase known, it opens
// with the phrase (in Node's OpenSSL too), a store carries the server's
// other entries over, and a restore on another device adds the key,
// unlocked. A Rootiest certificate made here (fake-wks-relay.ts) is the key.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createPrivateKey } from 'node:crypto';
import { useCryptoKeysStore, type SmimeCertRecord } from '../../../stores/crypto-keys-store';
import { useAccountStore } from '../../../stores/account-store';
import { getManagedCertificate, getOwnCertificate } from '../rootiest-certificate';
import { isUnlocked, lockAll, ownKeys, unlockedSmimeKey } from '../keyring';
import { openEncryptedKey } from '../smime/encrypted-key';
import {
  backedUp, backupEntries, forgetKeptEntries, hasKeptEntries, keepEntries, restoreBackupEntries, sealEncryptedKey,
} from '../smime-key-backup';
import { makeFakeRelay, type FakeRelay } from './fake-wks-relay';
import { useNodeCrypto } from './helpers';

const secure = vi.hoisted(() => new Map<string, string>());
const status = vi.hoisted(() => ({ managed: false }));

vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  setItemAsync: vi.fn(async (k: string, v: string) => {
    if (v.length > 2048) throw new Error('value too large for SecureStore');
    secure.set(k, v);
  }),
  getItemAsync: vi.fn(async (k: string) => secure.get(k) ?? null),
  deleteItemAsync: vi.fn(async (k: string) => {
    secure.delete(k);
  }),
}));

vi.mock('../../../api/jmap-client', () => ({
  jmapClient: {
    serverUrl: 'https://mail.rootiest.dev',
    usesBearerAuth: true,
    authHeader: 'Bearer test-token',
    username: 'sam@rootiest.org',
    ensureFreshToken: async () => undefined,
  },
}));

vi.mock('../../rootiest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../rootiest')>()),
  isRootiest: true,
}));

vi.mock('../managed-key', () => ({
  releaseStatus: vi.fn(async () => ({ available: true, managed: status.managed, since: null, signIn: null })),
}));

const PASS = 'correct horse battery staple';
const PHRASE = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
let relay: FakeRelay;

async function useRelay(opts: Parameters<typeof makeFakeRelay>[0] = {}): Promise<FakeRelay> {
  relay = await makeFakeRelay(opts);
  status.managed = relay.managed;
  vi.stubGlobal('fetch', relay.fetch);
  return relay;
}

const smimeKeys = () => ownKeys('smime').filter((r): r is SmimeCertRecord => r.kind === 'smime');
const pkcs8Of = (id: string) => unlockedSmimeKey(id)?.pkcs8;

beforeAll(() => {
  useNodeCrypto();
});

beforeEach(async () => {
  secure.clear();
  lockAll();
  useCryptoKeysStore.setState({ keys: [] });
  useAccountStore.setState({ activeAccountId: 'acct-1' });
  await AsyncStorage.clear();
  await useRelay();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the entry', () => {
  it('is PBES2 that opens with the phrase, here and in OpenSSL', async () => {
    const pair = await globalThis.crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
    const pkcs8 = new Uint8Array(await globalThis.crypto.subtle.exportKey('pkcs8', pair.privateKey));
    const sealed = await sealEncryptedKey(pkcs8, PHRASE);
    expect(sealed).toMatch(/^-----BEGIN ENCRYPTED PRIVATE KEY-----/);
    expect(Array.from(await openEncryptedKey(sealed, PHRASE))).toEqual(Array.from(pkcs8));
    await expect(openEncryptedKey(sealed, 'nope')).rejects.toThrow();
    const key = createPrivateKey({ key: sealed, format: 'pem', passphrase: PHRASE });
    expect(key.asymmetricKeyDetails?.namedCurve).toBe('prime256v1');
  });

  it('is made once for an unlocked key of the member\'s own, never for a managed one', async () => {
    await getOwnCertificate(PASS);
    expect(await keepEntries(smimeKeys(), pkcs8Of, PHRASE)).toBe(1);
    expect(await keepEntries(smimeKeys(), pkcs8Of, PHRASE)).toBe(0);
    const [entry] = await backupEntries();
    expect(entry.chain).toHaveLength(2);
    expect((await openEncryptedKey(entry.encryptedKey, PHRASE))[0]).toBe(0x30);
    // Locked: nothing to make.
    await forgetKeptEntries();
    lockAll();
    expect(await keepEntries(smimeKeys(), pkcs8Of, PHRASE)).toBe(0);
    expect(await hasKeptEntries()).toBe(false);
    // Managed.
    await useRelay({ managed: true });
    const managed = await getManagedCertificate();
    expect(backedUp(managed!)).toBe(false);
  });
});

describe('a store', () => {
  it('carries the server\'s other entries over and replaces the same certificate\'s', async () => {
    await getOwnCertificate(PASS);
    await keepEntries(smimeKeys(), pkcs8Of, PHRASE);
    const [mine] = await backupEntries();
    const other = { certificate: '-----BEGIN CERTIFICATE-----\nOTHER\n-----END CERTIFICATE-----', chain: [], encryptedKey: 'x' };
    expect(await backupEntries([other, { ...mine, encryptedKey: 'old' }])).toEqual([other, mine]);
  });
});

describe('a restore on another device', () => {
  it('adds the keys the phrase opens, unlocked, once', async () => {
    const own = await getOwnCertificate(PASS);
    await keepEntries(smimeKeys(), pkcs8Of, PHRASE);
    const entries = await backupEntries();
    // Another device.
    secure.clear();
    lockAll();
    useCryptoKeysStore.setState({ keys: [] });
    await AsyncStorage.clear();
    expect(await restoreBackupEntries(entries, 'nope '.repeat(12))).toBe(0);
    expect(await restoreBackupEntries(entries, `  ${PHRASE.toUpperCase().split(' ').join('  ')} `)).toBe(1);
    expect(await restoreBackupEntries(entries, PHRASE)).toBe(0);
    const [restored] = smimeKeys();
    expect(restored.fingerprint).toBe(own.fingerprint);
    expect(isUnlocked(restored)).toBe(true);
  });
});
