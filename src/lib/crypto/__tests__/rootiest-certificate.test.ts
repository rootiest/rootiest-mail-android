// "Get a Rootiest certificate" (rootiest/rootiest-infra#342, #95) against a
// stand-in for the key service (fake-wks-relay.ts): a member's own P-384
// key made here and kept as a .p12, a managed member's key opened with the
// managed phrase, renewal, "Change addresses", the section hidden when the
// service is off, and the certificate signing and opening mail in the
// app's own S/MIME code.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCryptoKeysStore, type SmimeCertRecord } from '../../../stores/crypto-keys-store';
import { useAccountStore } from '../../../stores/account-store';
import {
  changeCertificateAddresses, currentCertificate, ecdsaRawToDer, getManagedCertificate, getOwnCertificate, loadCertificateSection,
  maintainCertificate, publishCertificateAgain, rootiestRecords, RENEW_INTERVAL_MS,
} from '../rootiest-certificate';
import {
  deleteKey, isUnlocked, lockAll, ownKeyFor, unlock, unlockedSmimeKey, unlockRecoveryKeys, unlockWithSaved, rememberPassphrase,
} from '../keyring';
import { smimeDecrypt, smimeEncrypt, smimeSignOpaque, smimeVerifyOpaque } from '../smime/cms';
import { makeTrust } from '../smime/trust';
import { openPkcs12 } from '../smime/pkcs12';
import { base64Decode } from '../mime';
import { makeFakeRelay, type FakeRelay } from './fake-wks-relay';
import { hasOpenssl, openssl, useNodeCrypto } from './helpers';
import { pem } from './smime-ca-helpers';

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

const DAY = 86_400_000;
const PASS = 'correct horse battery staple';
const MESSAGE = new TextEncoder().encode('Content-Type: text/plain\r\n\r\nSee you at noon.\r\n');

let relay: FakeRelay;

async function useRelay(opts: Parameters<typeof makeFakeRelay>[0] = {}): Promise<FakeRelay> {
  relay = await makeFakeRelay(opts);
  status.managed = relay.managed;
  vi.stubGlobal('fetch', relay.fetch);
  return relay;
}

beforeAll(() => {
  useNodeCrypto();
});

beforeEach(async () => {
  secure.clear();
  lockAll();
  useCryptoKeysStore.setState({ keys: [] });
  useAccountStore.setState({ activeAccountId: 'acct-1' });
  await AsyncStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The app signs with the record's unlocked key and chain, and checks the signature against the relay's root. */
async function signsAndVerifies(record: SmimeCertRecord, from: string) {
  const unlocked = unlockedSmimeKey(record.id);
  expect(unlocked).toBeTruthy();
  const cms = await smimeSignOpaque(MESSAGE, {
    pkcs8: unlocked!.pkcs8,
    certificate: base64Decode(record.certificate),
    chain: record.chain.map((c) => base64Decode(c)),
    algorithm: record.algorithm,
  });
  const { status: verdict, mimeBytes } = await smimeVerifyOpaque(cms, from, { trust: makeTrust({ issuers: [relay.root.der] }) });
  expect(new TextDecoder().decode(mimeBytes)).toBe(new TextDecoder().decode(MESSAGE));
  return verdict;
}

describe('a member\'s own key', () => {
  it('is made here, certified for the chosen addresses with a raw signature, and kept as a .p12 under the passphrase', async () => {
    await useRelay({ available: ['sam@rootiest.org', 'sam@rootiest.fyi', 'admin@rootiest.org'] });
    const record = await getOwnCertificate(PASS, { addresses: ['sam@rootiest.org', 'sam@rootiest.fyi'] });

    expect(relay.encodings).toEqual(['raw']);
    expect(record.rootiest).toMatchObject({ managed: false, addresses: ['sam@rootiest.org', 'sam@rootiest.fyi'], serial: relay.issued[0].serial });
    expect(record.rootiest.smimea).toEqual({ 'sam@rootiest.org': 'created', 'sam@rootiest.fyi': 'created' });
    expect(record.algorithm).toBe('ECDSA-P384');
    expect(record.account).toBe('acct-1');
    expect(record.emails.sort()).toEqual(['sam@rootiest.fyi', 'sam@rootiest.org']);
    expect(record.chain).toHaveLength(2);
    expect(isUnlocked(record)).toBe(true);

    // Stored as an imported .p12 is: it opens with the passphrase, and only with it.
    const stored = [...secure.entries()].filter(([k]) => k.startsWith(`bulwark_crypto_smime.${record.id.replace(/[^a-zA-Z0-9._-]/g, '_')}`));
    expect(stored.length).toBeGreaterThan(0);
    lockAll();
    expect(isUnlocked(record)).toBe(false);
    await expect(unlock(record, 'wrong')).rejects.toThrow(/password/i);
    await unlock(record, PASS);
    expect(isUnlocked(record)).toBe(true);
  });

  it('is accepted by the service with a DER signature too', async () => {
    await useRelay();
    await getOwnCertificate(PASS, { encoding: 'der' });
    expect(relay.encodings).toEqual(['der']);
    // Without a choice, every available address.
    expect(currentCertificate()?.rootiest.addresses).toEqual(['sam@rootiest.org', 'sam@rootiest.fyi']);
  });

  it('asks for a new challenge once when the service lost the first (bad_challenge)', async () => {
    await useRelay();
    relay.forgetNextChallenge = true;
    await getOwnCertificate(PASS);
    expect(relay.requests.map((r) => r.action)).toEqual(['challenge', 'issue', 'challenge', 'issue']);
    expect(relay.issued).toHaveLength(1);
  });

  it('stores nothing when the service refuses', async () => {
    await useRelay();
    relay.failWith = [429, 'rate_limited'];
    await expect(getOwnCertificate(PASS)).rejects.toMatchObject({ code: 'rate_limited' });
    expect(useCryptoKeysStore.getState().keys).toEqual([]);
    expect(secure.size).toBe(0);
  });

  it('signs mail the app verifies against the root, and is the key the composer picks', async () => {
    await useRelay();
    const record = await getOwnCertificate(PASS);
    const verdict = await signsAndVerifies(record, 'sam@rootiest.fyi');
    expect(verdict.signatureValid).toBe(true);
    expect(verdict.signerVerified).toBe(true);
    expect(ownKeyFor('smime', 'sam@rootiest.org')?.id).toBe(record.id);
  });

  it('opens mail encrypted to it (ECDH), by the app and by OpenSSL', async () => {
    await useRelay();
    const record = await getOwnCertificate(PASS);
    const cert = base64Decode(record.certificate);
    const key = { id: record.id, certificate: cert, pkcs8: unlockedSmimeKey(record.id)!.pkcs8 };

    const fromApp = await smimeEncrypt(MESSAGE, [cert], cert);
    expect(new TextDecoder().decode((await smimeDecrypt(fromApp, [key])).mimeBytes)).toBe(new TextDecoder().decode(MESSAGE));

    if (hasOpenssl()) {
      const fromOpenssl = openssl(
        ['cms', '-encrypt', '-binary', '-aes-256-cbc', '-in', 'msg.txt', '-outform', 'DER', '-out', 'out.der', 'cert.pem'],
        { 'msg.txt': MESSAGE, 'cert.pem': pem(cert) },
        'out.der',
      );
      expect(new TextDecoder().decode((await smimeDecrypt(fromOpenssl, [key])).mimeBytes)).toBe(new TextDecoder().decode(MESSAGE));
    }
  });

  it('leaves the .p12 readable by OpenSSL', async () => {
    if (!hasOpenssl()) return;
    await useRelay();
    const record = await getOwnCertificate(PASS);
    const p12 = (await import('../smime/pkcs12')).buildPkcs12(unlockedSmimeKey(record.id)!.pkcs8, base64Decode(record.certificate), [], PASS, 2048);
    const out = openssl(['pkcs12', '-in', 'k.p12', '-nodes', '-passin', `pass:${PASS}`, '-out', 'k.pem'], { 'k.p12': await p12 }, 'k.pem');
    expect(new TextDecoder().decode(out)).toMatch(/BEGIN PRIVATE KEY/);
    expect((await openPkcs12(await p12, PASS))[0].certificate).toEqual(base64Decode(record.certificate));
  });
});

describe('renewal', () => {
  it('renews a certificate with under 30 days left, for the same key and addresses still available, once a day', async () => {
    await useRelay({ available: ['sam@rootiest.org', 'sam@rootiest.fyi', 'sam@rootiest.me'], lifetimeMs: 20 * DAY });
    const first = await getOwnCertificate(PASS, { addresses: ['sam@rootiest.org', 'sam@rootiest.fyi'] });
    relay.available = ['sam@rootiest.org', 'sam@rootiest.me'];
    relay.lifetimeMs = 365 * DAY;

    expect(await maintainCertificate()).toBe('renewed');
    const renewed = currentCertificate()!;
    expect(renewed.id).not.toBe(first.id);
    // The same key: the renewal signed the challenge with it.
    expect(renewed.rootiest.keyId).toBe(first.rootiest.keyId);
    expect(relay.encodings).toEqual(['raw', 'raw']);
    expect(renewed.rootiest.addresses).toEqual(['sam@rootiest.org']);
    expect(relay.requests.filter((r) => r.action === 'issue').at(-1)?.addresses).toEqual(['sam@rootiest.org']);
    // The old one stays, for old mail; both unlocked; the new one signs.
    expect(rootiestRecords().map((r) => r.id)).toEqual([renewed.id, first.id]);
    expect(isUnlocked(first) && isUnlocked(renewed)).toBe(true);
    expect(ownKeyFor('smime', 'sam@rootiest.org')?.id).toBe(renewed.id);
    expect((await signsAndVerifies(renewed, 'sam@rootiest.org')).signerVerified).toBe(true);

    // The new .p12 is under the same passphrase.
    lockAll();
    await unlock(renewed, PASS);
    // ...which opens the older certificate of the same key too.
    expect(isUnlocked(first)).toBe(true);
    expect(await maintainCertificate()).toBe('current');
  });

  it('waits for the key to be unlocked, and tries at most once a day', async () => {
    await useRelay({ lifetimeMs: 10 * DAY });
    await getOwnCertificate(PASS);
    lockAll();
    expect(await maintainCertificate()).toBe('locked');
    expect(relay.issued).toHaveLength(1);

    await unlock(currentCertificate()!, PASS);
    relay.failWith = [429, 'rate_limited'];
    const now = Date.now();
    expect(await maintainCertificate(now)).toBe('failed');
    expect(await maintainCertificate(now + 60_000)).toBe('waiting');
    relay.failWith = null;
    expect(await maintainCertificate(now + RENEW_INTERVAL_MS + 1)).toBe('renewed');
  });

  it('renews a managed certificate by asking for a new one', async () => {
    await useRelay({ managed: true, lifetimeMs: 10 * DAY });
    const first = (await getManagedCertificate())!;
    relay.lifetimeMs = 365 * DAY;
    expect(await maintainCertificate()).toBe('renewed');
    const renewed = currentCertificate()!;
    expect(renewed.id).not.toBe(first.id);
    expect(renewed.rootiest.managed).toBe(true);
    expect(relay.requests.filter((r) => r.action === 'issue').every((r) => !('publicKey' in r))).toBe(true);
  });
});

describe('a managed member', () => {
  it('gets a certificate without a passphrase; its key opens with the managed phrase', async () => {
    await useRelay({ managed: true });
    const record = (await getManagedCertificate({ addresses: ['sam@rootiest.org'] }))!;
    expect(record.rootiest).toMatchObject({ managed: true, addresses: ['sam@rootiest.org'] });
    expect(relay.requests.map((r) => r.action)).toEqual(['issue', 'get']);
    expect(relay.requests[0]).toEqual({ action: 'issue', addresses: ['sam@rootiest.org'] });
    expect(record.rootiest.smimea).toEqual({ 'sam@rootiest.org': 'created' });
    // Nobody had the phrase this session: it waits, locked.
    expect(isUnlocked(record)).toBe(false);

    await expect(unlock(record, 'not the phrase')).rejects.toThrow(/passphrase/i);
    // The phrase from a key release, however it was typed.
    await unlock(record, relay.phrase.toUpperCase().split(' ').join(',  '));
    expect(isUnlocked(record)).toBe(true);
    expect((await signsAndVerifies(record, 'sam@rootiest.org')).signerVerified).toBe(true);
  });

  it('opens with the phrase a sign-in gives, and keeps it as "Unlock your keys" says', async () => {
    await useRelay({ managed: true });
    const record = (await getManagedCertificate())!;
    await unlockRecoveryKeys(relay.phrase, 'device');
    expect(isUnlocked(record)).toBe(true);

    // Next session: the phrase kept with the device opens it, and a renewed certificate, without asking.
    lockAll();
    expect(await unlockWithSaved(record, 'device', { auto: true })).toBe(true);
    const next = (await getManagedCertificate())!;
    expect(isUnlocked(next)).toBe(true);
  });

  it('gets on a new device the certificates the service holds, keys under the managed phrase', async () => {
    await useRelay({ managed: true });
    await getManagedCertificate();
    useCryptoKeysStore.setState({ keys: [] });
    secure.clear();
    const loaded = await loadCertificateSection();
    expect(loaded.kind).toBe('ready');
    if (loaded.kind !== 'ready') return;
    expect(loaded.managed).toBe(true);
    expect(loaded.imported).toBe(1);
    expect(loaded.current?.rootiest.managed).toBe(true);
    await unlock(loaded.current!, relay.phrase);
    expect(isUnlocked(loaded.current!)).toBe(true);
  });

  it('gets on a new device the expired ones too, to read old mail, never as the current one', async () => {
    await useRelay({ managed: true });
    await getManagedCertificate();
    await getManagedCertificate();
    // The first one ran out on the service.
    relay.issued[0].notAfter = new Date(Date.now() - DAY).toISOString();
    useCryptoKeysStore.setState({ keys: [] });
    secure.clear();
    const loaded = await loadCertificateSection();
    expect(loaded.kind).toBe('ready');
    if (loaded.kind !== 'ready') return;
    expect(loaded.imported).toBe(2);
    expect(loaded.current?.rootiest.serial).toBe(relay.issued[1].serial.toLowerCase());
  });
});

describe('Change addresses', () => {
  it('gets a new certificate for the same key; the addresses left out have their records removed', async () => {
    await useRelay({ available: ['sam@rootiest.org', 'sam@rootiest.fyi', 'sam@rootiest.me'] });
    const first = await getOwnCertificate(PASS);
    const changed = (await changeCertificateAddresses(['sam@rootiest.me']))!;
    expect(changed.rootiest.keyId).toBe(first.rootiest.keyId);
    expect(changed.rootiest.addresses).toEqual(['sam@rootiest.me']);
    expect(changed.rootiest.smimea).toEqual({ 'sam@rootiest.me': 'updated', 'sam@rootiest.org': 'removed', 'sam@rootiest.fyi': 'removed' });
    expect(currentCertificate()?.id).toBe(changed.id);
  });

  it('asks for the passphrase of a locked key, and says when it is wrong', async () => {
    await useRelay({ available: ['sam@rootiest.org', 'sam@rootiest.fyi'] });
    await getOwnCertificate(PASS);
    lockAll();
    await expect(changeCertificateAddresses(['sam@rootiest.org'])).rejects.toMatchObject({ code: 'locked' });
    await expect(changeCertificateAddresses(['sam@rootiest.org'], { passphrase: 'nope' })).rejects.toMatchObject({ code: 'bad_passphrase' });
    const changed = (await changeCertificateAddresses(['sam@rootiest.org'], { passphrase: PASS }))!;
    expect(changed.rootiest.addresses).toEqual(['sam@rootiest.org']);
  });

  it('refuses addresses the member may not certify (bad_address), naming them', async () => {
    await useRelay();
    await getOwnCertificate(PASS);
    await expect(changeCertificateAddresses(['sam@rootiest.org', 'boss@rootiest.org'])).rejects.toMatchObject({ code: 'bad_address', addresses: ['boss@rootiest.org'] });
  });

  it('gets a managed member a new managed certificate', async () => {
    await useRelay({ managed: true });
    await getManagedCertificate();
    const changed = (await changeCertificateAddresses(['sam@rootiest.fyi']))!;
    expect(changed.rootiest).toMatchObject({ managed: true, addresses: ['sam@rootiest.fyi'] });
  });
});

describe('the section', () => {
  it('is hidden when the members CA is off (not_configured) or the service refuses', async () => {
    await useRelay();
    relay.failWith = [503, 'not_configured'];
    expect(await loadCertificateSection()).toEqual({ kind: 'hidden' });
    relay.failWith = [401, 'unauthorized'];
    expect(await loadCertificateSection()).toEqual({ kind: 'hidden' });
    relay.failWith = null;
    const loaded = await loadCertificateSection();
    expect(loaded).toMatchObject({ kind: 'ready', managed: false, current: undefined });
  });

  it('publishes again and keeps the new outcome', async () => {
    await useRelay();
    const record = await getOwnCertificate(PASS);
    await publishCertificateAgain();
    expect(currentCertificate()?.id).toBe(record.id);
    expect(currentCertificate()?.rootiest.smimea).toEqual({ 'sam@rootiest.org': 'updated', 'sam@rootiest.fyi': 'updated' });
  });
});

describe('keys of other accounts and deleting', () => {
  it('shows a certificate only to the account it was issued for', async () => {
    await useRelay();
    const record = await getOwnCertificate(PASS);
    useAccountStore.setState({ activeAccountId: 'acct-2' });
    expect(currentCertificate()).toBeUndefined();
    useAccountStore.setState({ activeAccountId: 'acct-1' });
    expect(currentCertificate()?.id).toBe(record.id);
  });

  it('keeps the shared passphrase while another certificate of the key needs it', async () => {
    await useRelay({ available: ['sam@rootiest.org', 'sam@rootiest.fyi'] });
    const first = await getOwnCertificate(PASS);
    await rememberPassphrase(first, PASS, 'device');
    const second = (await changeCertificateAddresses(['sam@rootiest.org']))!;
    await deleteKey(first);
    lockAll();
    expect(await unlockWithSaved(second, 'device')).toBe(true);
  });
});

describe('signatures for the challenge', () => {
  it('turns r || s into a DER ECDSA-Sig-Value, with the sign bit padded', () => {
    const raw = new Uint8Array(96);
    raw[0] = 0x80;
    raw[48] = 0x00;
    raw[95] = 0x01;
    const der = ecdsaRawToDer(raw);
    expect(der[0]).toBe(0x30);
    // r: 49 bytes (a zero before 0x80), s: 1 byte.
    expect(Array.from(der.subarray(2, 5))).toEqual([0x02, 49, 0x00]);
    expect(Array.from(der.subarray(der.length - 3))).toEqual([0x02, 1, 0x01]);
  });
});
