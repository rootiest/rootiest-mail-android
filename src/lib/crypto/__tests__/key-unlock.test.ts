// Keeping a key's passphrase on the device (rootiest #23): behind a
// fingerprint or face, or with the device; unlocking with it later, and the
// way back to typing it when the check is cancelled or the passphrase no
// longer fits. Also when App lock asks again.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as openpgp from 'openpgp';
import {
  importPgpKey, lockAll, isUnlocked, deleteKey, rememberPassphrase, unlockWithSaved, changeUnlockMode, forgetPassphrase, unlock,
} from '../keyring';
import { useCryptoKeysStore, type PgpKeyRecord } from '../../../stores/crypto-keys-store';
import { lockDue } from '../../app-lock';
import { makePgpKey, useNodeCrypto } from './helpers';

// Values stored with requireAuthentication sit apart and need the "fingerprint" (`bio.answer`) to be read or written.
const secure = vi.hoisted(() => ({ plain: new Map<string, string>(), bio: new Map<string, string>(), answer: 'ok' as 'ok' | 'cancel', prompts: 0 }));

vi.mock('expo-secure-store', () => {
  const pick = (o?: { requireAuthentication?: boolean; keychainService?: string }) =>
    (o?.requireAuthentication || o?.keychainService === 'bulwark_crypto_biometric' ? secure.bio : secure.plain);
  const check = (o?: { requireAuthentication?: boolean }) => {
    if (!o?.requireAuthentication) return;
    secure.prompts++;
    if (secure.answer === 'cancel') throw new Error('User canceled the authentication');
  };
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
    canUseBiometricAuthentication: () => true,
    setItemAsync: vi.fn(async (k: string, v: string, o?: { requireAuthentication?: boolean }) => {
      check(o);
      pick(o).set(k, v);
    }),
    getItemAsync: vi.fn(async (k: string, o?: { requireAuthentication?: boolean }) => {
      if (!pick(o).has(k)) return null;
      check(o);
      return pick(o).get(k) ?? null;
    }),
    deleteItemAsync: vi.fn(async (k: string, o?: { keychainService?: string }) => {
      pick(o).delete(k);
    }),
  };
});

vi.mock('expo-local-authentication', () => ({ SecurityLevel: { NONE: 0 }, getEnrolledLevelAsync: vi.fn(), authenticateAsync: vi.fn() }));

beforeAll(() => {
  useNodeCrypto();
});

beforeEach(() => {
  secure.plain.clear();
  secure.bio.clear();
  secure.answer = 'ok';
  secure.prompts = 0;
  lockAll();
  useCryptoKeysStore.setState({ keys: [] });
});

async function ownKey(passphrase = 'correct horse'): Promise<PgpKeyRecord> {
  const k = await makePgpKey('me@example.org', passphrase);
  const record = await importPgpKey(k.privateKey, passphrase);
  lockAll();
  return record;
}

describe('a passphrase kept behind a fingerprint or face', () => {
  it('unlocks the key after the check, and nothing of it is readable without one', async () => {
    const record = await ownKey();
    expect(await rememberPassphrase(record, 'correct horse', 'biometric')).toBe(true);
    expect([...secure.plain.values()].join('')).not.toContain('correct horse');
    expect([...secure.bio.values()]).toEqual(['correct horse']);
    secure.prompts = 0;
    expect(await unlockWithSaved(record, 'biometric')).toBe(true);
    expect(isUnlocked(record)).toBe(true);
    expect(secure.prompts).toBe(1);
  });

  it('falls back to typing when the check is cancelled, and does not ask again by itself', async () => {
    const record = await ownKey();
    await rememberPassphrase(record, 'correct horse', 'biometric');
    secure.answer = 'cancel';
    secure.prompts = 0;
    expect(await unlockWithSaved(record, 'biometric', { auto: true })).toBe(false);
    expect(await unlockWithSaved(record, 'biometric', { auto: true })).toBe(false);
    expect(secure.prompts).toBe(1);
    // An Unlock tap asks again.
    secure.answer = 'ok';
    expect(await unlockWithSaved(record, 'biometric')).toBe(true);
  });

  it('asks once when several screens want the key at the same time', async () => {
    const record = await ownKey();
    await rememberPassphrase(record, 'correct horse', 'biometric');
    secure.prompts = 0;
    const results = await Promise.all([unlockWithSaved(record, 'biometric'), unlockWithSaved(record, 'biometric')]);
    expect(results).toEqual([true, true]);
    expect(secure.prompts).toBe(1);
  });

  it('is not saved when the check to save it is cancelled', async () => {
    const record = await ownKey();
    secure.answer = 'cancel';
    expect(await rememberPassphrase(record, 'correct horse', 'biometric')).toBe(false);
    expect(secure.bio.size).toBe(0);
  });
});

describe('a passphrase kept with the device', () => {
  it('unlocks the key without asking anything', async () => {
    const record = await ownKey();
    await rememberPassphrase(record, 'correct horse', 'device');
    expect(await unlockWithSaved(record, 'device', { auto: true })).toBe(true);
    expect(secure.prompts).toBe(0);
  });

  it('is dropped when it no longer fits the key', async () => {
    const record = await ownKey();
    await rememberPassphrase(record, 'old passphrase', 'device');
    expect(await unlockWithSaved(record, 'device')).toBe(false);
    expect([...secure.plain.keys()].some((k) => k.includes('pass.'))).toBe(false);
  });
});

describe('the unlock mode', () => {
  it('keeps nothing and unlocks nothing when the passphrase is typed', async () => {
    const record = await ownKey();
    expect(await rememberPassphrase(record, 'correct horse', 'passphrase')).toBe(false);
    expect(await unlockWithSaved(record, 'passphrase')).toBe(false);
  });

  it('unlocks a key without a passphrase in every mode', async () => {
    const { privateKey } = await openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ email: 'me@example.org' }], format: 'armored' });
    const record = await importPgpKey(privateKey, '');
    lockAll();
    expect(await unlockWithSaved(record, 'passphrase')).toBe(true);
  });

  it('moves a passphrase typed this session to the new mode, and removes it when typing is chosen', async () => {
    const record = await ownKey();
    await unlock(record, 'correct horse');
    await changeUnlockMode('passphrase', 'device');
    expect([...secure.plain.entries()].some(([k, v]) => k.includes('pass.') && v === 'correct horse')).toBe(true);
    await changeUnlockMode('device', 'biometric');
    expect([...secure.plain.keys()].some((k) => k.includes('pass.'))).toBe(false);
    expect([...secure.bio.values()]).toEqual(['correct horse']);
    await changeUnlockMode('biometric', 'passphrase');
    expect(secure.bio.size).toBe(0);
  });

  it('moves a saved passphrase from a past session too', async () => {
    const record = await ownKey();
    await rememberPassphrase(record, 'correct horse', 'device');
    lockAll();
    await changeUnlockMode('device', 'biometric');
    expect([...secure.bio.values()]).toEqual(['correct horse']);
  });

  it('forgets the passphrase with the key', async () => {
    const record = await ownKey();
    await rememberPassphrase(record, 'correct horse', 'device');
    await rememberPassphrase(record, 'correct horse', 'biometric');
    await deleteKey(record);
    expect(secure.plain.size + secure.bio.size).toBe(0);
    await forgetPassphrase(record);
  });
});

describe('App lock', () => {
  it('asks again once the app was in the background long enough', () => {
    expect(lockDue(null, 10_000, 0)).toBe(false);
    expect(lockDue(1_000, 1_000, 0)).toBe(true);
    expect(lockDue(1_000, 60_000, 60)).toBe(false);
    expect(lockDue(1_000, 61_000, 60)).toBe(true);
  });
});
