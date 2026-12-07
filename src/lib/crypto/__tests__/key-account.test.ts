// A member's own key belongs to one account (lib/crypto/key-account.ts): with
// two accounts on one phone, neither sees, unlocks, backs up or changes the
// other's recovery key, and signing out of one keeps its key, hidden, until it
// signs in again. Contacts' keys stay shared.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { newRecoveryPhrase } from '../recovery-phrase';
import { readBackup } from '../key-backup';
import {
  lockAll, isUnlocked, memberBackup, ownKeyFor, recoveryKeys, setUpMemberKey, unlockedPgpKeys, unlockRecoveryKeys,
} from '../keyring';
import { claimUntaggedKeys, ownerOf, visibleKeys } from '../key-account';
import { useCryptoKeysStore, upsertRecord, type PgpKeyRecord } from '../../../stores/crypto-keys-store';
import { useAccountStore, type AccountEntry } from '../../../stores/account-store';
import { useNodeCrypto } from './helpers';

const secure = vi.hoisted(() => ({ plain: new Map<string, string>(), bio: new Map<string, string>() }));

vi.mock('expo-secure-store', () => {
  const pick = (o?: { requireAuthentication?: boolean; keychainService?: string }) =>
    (o?.requireAuthentication || o?.keychainService === 'bulwark_crypto_biometric' ? secure.bio : secure.plain);
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
    canUseBiometricAuthentication: () => true,
    setItemAsync: vi.fn(async (k: string, v: string, o?: { requireAuthentication?: boolean }) => { pick(o).set(k, v); }),
    getItemAsync: vi.fn(async (k: string, o?: { requireAuthentication?: boolean }) => pick(o).get(k) ?? null),
    deleteItemAsync: vi.fn(async (k: string, o?: { keychainService?: string }) => { pick(o).delete(k); }),
  };
});
vi.mock('expo-local-authentication', () => ({ SecurityLevel: { NONE: 0 }, getEnrolledLevelAsync: vi.fn(), authenticateAsync: vi.fn() }));

const account = (id: string, email: string): AccountEntry => ({ id, email, username: email, serverUrl: 'https://mail.rootiest.dev' }) as AccountEntry;
const ROOTIEST = account('rootiest@mail.rootiest.dev', 'rootiest@rootiest.org');
const ALICE = account('alice@mail.rootiest.dev', 'alice@rootiest.org');

function signedIn(accounts: AccountEntry[], active: AccountEntry | null) {
  useAccountStore.setState({ accounts, activeAccountId: active?.id ?? null });
}

beforeAll(() => useNodeCrypto());

beforeEach(() => {
  secure.plain.clear();
  secure.bio.clear();
  lockAll();
  useCryptoKeysStore.setState({ keys: [] });
  signedIn([ROOTIEST, ALICE], ROOTIEST);
});

describe('two accounts on one phone', () => {
  it('ties a new key to the account it was set up for, and only that account sees it', async () => {
    const phrase = newRecoveryPhrase();
    const mine = await setUpMemberKey({ name: 'Rootiest', emails: ['rootiest@rootiest.org'], phrase, mode: 'device' });
    expect(useCryptoKeysStore.getState().keys[0]).toMatchObject({ id: mine.id, account: ROOTIEST.id });
    expect(recoveryKeys().map((k) => k.id)).toEqual([mine.id]);

    signedIn([ROOTIEST, ALICE], ALICE);
    expect(recoveryKeys()).toEqual([]);
    expect(visibleKeys()).toEqual([]);
    expect(ownKeyFor('pgp', 'rootiest@rootiest.org')).toBeUndefined();
    // Unlocked for rootiest, but alice's session can't use it.
    expect(isUnlocked(mine)).toBe(true);
    expect(unlockedPgpKeys()).toEqual([]);
    // Nor unlock it with its phrase, nor back it up.
    expect(await unlockRecoveryKeys(phrase, 'device')).toBe(0);
  });

  it('keeps each account\'s backup to its own keys', async () => {
    const rootiestPhrase = newRecoveryPhrase();
    const r = await setUpMemberKey({ name: 'Rootiest', emails: ['rootiest@rootiest.org'], phrase: rootiestPhrase, mode: 'device' });
    signedIn([ROOTIEST, ALICE], ALICE);
    const alicePhrase = newRecoveryPhrase();
    const a = await setUpMemberKey({ name: 'Alice', emails: ['alice@rootiest.org'], phrase: alicePhrase, mode: 'device' });
    expect(recoveryKeys().map((k) => k.id)).toEqual([a.id]);
    expect((await readBackup(await memberBackup(), alicePhrase)).map((k) => k.fingerprint)).toEqual([a.id]);

    signedIn([ROOTIEST, ALICE], ROOTIEST);
    expect(recoveryKeys().map((k) => k.id)).toEqual([r.id]);
    expect((await readBackup(await memberBackup(), rootiestPhrase)).map((k) => k.fingerprint)).toEqual([r.id]);
  });

  it('keeps a signed-out account\'s key on the phone, hidden, and shows it again on signing in', async () => {
    const mine = await setUpMemberKey({ name: 'Rootiest', emails: ['rootiest@rootiest.org'], phrase: newRecoveryPhrase(), mode: 'passphrase' });
    signedIn([ALICE], ALICE);
    expect(useCryptoKeysStore.getState().keys.map((k) => k.id)).toEqual([mine.id]);
    expect(recoveryKeys()).toEqual([]);
    signedIn([ALICE, ROOTIEST], ROOTIEST);
    expect(recoveryKeys().map((k) => k.id)).toEqual([mine.id]);
  });

  it('shares keys that aren\'t a member\'s own', () => {
    const contact = { kind: 'pgp', id: 'c', emails: ['bob@example.org'], hasPrivate: false, source: 'wkd' } as PgpKeyRecord;
    useCryptoKeysStore.setState({ keys: [contact] });
    signedIn([ROOTIEST, ALICE], ALICE);
    expect(visibleKeys()).toEqual([contact]);
  });
});

describe('keys from before they were tied to an account', () => {
  const untagged = (email: string) => ({ kind: 'pgp', id: email, emails: [email], hasPrivate: true, recovery: true, source: 'setup' }) as PgpKeyRecord;

  it('go to the one account whose address is on the key', () => {
    useCryptoKeysStore.setState({ keys: [untagged('rootiest@rootiest.org'), untagged('alice@rootiest.org')] });
    expect(claimUntaggedKeys()).toBe(2);
    expect(useCryptoKeysStore.getState().keys.map((k) => (k as PgpKeyRecord).account)).toEqual([ROOTIEST.id, ALICE.id]);
  });

  it('stay hidden when their account isn\'t signed in, never handed to the only account there is', () => {
    signedIn([ALICE], ALICE);
    useCryptoKeysStore.setState({ keys: [untagged('rootiest@rootiest.org')] });
    expect(claimUntaggedKeys()).toBe(0);
    expect(recoveryKeys()).toEqual([]);
    expect(ownerOf(untagged('rootiest@rootiest.org'), [ALICE])).toBeNull();
    // Rootiest signs in again: the key is theirs.
    signedIn([ALICE, ROOTIEST], ROOTIEST);
    expect(claimUntaggedKeys()).toBe(1);
    expect(recoveryKeys().map((k) => k.id)).toEqual(['rootiest@rootiest.org']);
  });

  it('stay hidden when two accounts share an address on the key', () => {
    expect(ownerOf({ ...untagged('rootiest@rootiest.org'), emails: ['rootiest@rootiest.org', 'alice@rootiest.org'] }, [ROOTIEST, ALICE])).toBeNull();
  });
});

describe('a public copy of a member\'s own key', () => {
  it('keeps what makes it theirs', () => {
    const own = { kind: 'pgp', id: 'k', emails: ['rootiest@rootiest.org'], hasPrivate: true, recovery: true, managed: true, account: ROOTIEST.id, source: 'setup' } as PgpKeyRecord;
    const fromWkd = { kind: 'pgp', id: 'k', emails: ['rootiest@rootiest.org'], hasPrivate: false, source: 'wkd' } as PgpKeyRecord;
    expect(upsertRecord([own], fromWkd)[0]).toMatchObject({ hasPrivate: true, recovery: true, managed: true, account: ROOTIEST.id, source: 'setup' });
  });
});
