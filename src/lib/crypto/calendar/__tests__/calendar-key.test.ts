// The calendar key (#95), kept as the webmail's Encryption plugin keeps it
// (its src/rootiest/calendar-key.ts): loading it from the key service,
// making a first one only when there is none, and encrypting it again to
// the member's current keys.
import { beforeAll, describe, expect, it } from 'vitest';
import * as openpgp from 'openpgp';
import {
  CalendarCryptoError,
  calendarRecipients,
  isCalendarKeyPayload,
  keepCalendarKeyCurrent,
  loadCalendarKeyPayload,
  newCalendarKeyPayload,
  openCalendarKey,
  sealCalendarKey,
  sealedForKeys,
  type CalendarKeyDeps,
} from '../calendar-key';
import { base64ToBytes } from '../event-crypto';

const ACCOUNT = 'acc-1';

async function newKey(email = 'sam@mail.example') {
  const { privateKey, publicKey } = await openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ email }], format: 'object' });
  return { privateKey, publicKey: publicKey.armor() };
}

let keyA: Awaited<ReturnType<typeof newKey>>;
let keyB: Awaited<ReturnType<typeof newKey>>;
beforeAll(async () => {
  [keyA, keyB] = await Promise.all([newKey(), newKey()]);
});

function fake({ encryptTo = [keyA.publicKey], unlocked = [keyA.privateKey], message = null as string | null, account = ACCOUNT as string | null } = {}) {
  const server = { message, puts: [] as { message: string; ifAbsent: boolean }[], gets: 0, failGet: false, failPut: false, raceWith: null as string | null };
  const deps: CalendarKeyDeps = {
    currentAccount: () => account,
    encryptTo: async () => encryptTo,
    unlockedKeys: () => unlocked,
    async fetch() {
      server.gets++;
      if (server.failGet) throw Object.assign(new Error('down'), { code: 'unavailable' });
      return server.message ? { message: server.message, updated: 'now' } : null;
    },
    async store(m, opts) {
      if (server.failPut) throw Object.assign(new Error('too big'), { code: 'too_large' });
      // Another device stores its key between our read and our put.
      if (server.raceWith) {
        server.message = server.raceWith;
        server.raceWith = null;
      }
      if (opts?.ifAbsent && server.message) return false;
      server.puts.push({ message: m, ifAbsent: !!opts?.ifAbsent });
      server.message = m;
      return true;
    },
  };
  return { server, deps };
}

async function rejectsWith(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toSatisfy((err: unknown) => err instanceof CalendarCryptoError && err.code === code);
}

describe('the calendar key payload', () => {
  it('is a 256-bit AES key and a 64-byte HMAC key, as WebCrypto makes them', () => {
    const payload = newCalendarKeyPayload();
    expect(base64ToBytes(payload.rawAes)).toHaveLength(32);
    expect(base64ToBytes(payload.rawHmac)).toHaveLength(64);
    expect(isCalendarKeyPayload(payload)).toBe(true);
    expect(isCalendarKeyPayload({ rawAes: 'AAAA', rawHmac: payload.rawHmac })).toBe(false);
    expect(isCalendarKeyPayload(null)).toBe(false);
  });

  it('round-trips through an OpenPGP message to the member\'s keys', async () => {
    const payload = newCalendarKeyPayload();
    const sealed = await sealCalendarKey(payload, [keyA.publicKey, keyB.publicKey]);
    expect(await openCalendarKey(sealed, [keyB.privateKey])).toEqual(payload);
    expect(await sealedForKeys(sealed, [keyA.publicKey, keyB.publicKey])).toBe(true);
    expect(await sealedForKeys(sealed, [keyA.publicKey])).toBe(false);
  });

  it('without the right unlocked key is MASTER_LOCKED; something else is UNWRAP_FAILED', async () => {
    const sealed = await sealCalendarKey(newCalendarKeyPayload(), [keyA.publicKey]);
    await rejectsWith(openCalendarKey(sealed, [keyB.privateKey]), 'MASTER_LOCKED');
    await rejectsWith(openCalendarKey('not a message', [keyA.privateKey]), 'UNWRAP_FAILED');
    const notKeys = await openpgp.encrypt({ message: await openpgp.createMessage({ text: '{"hello":1}' }), encryptionKeys: [await openpgp.readKey({ armoredKey: keyA.publicKey })] });
    await rejectsWith(openCalendarKey(notKeys as string, [keyA.privateKey]), 'UNWRAP_FAILED');
  });

  it('needs a key of the member\'s own to seal to', async () => {
    await rejectsWith(sealCalendarKey(newCalendarKeyPayload(), []), 'MASTER_UNAVAILABLE');
  });
});

describe('loading the calendar key', () => {
  it('opens the server\'s copy with the unlocked key', async () => {
    const payload = newCalendarKeyPayload();
    const { server, deps } = fake({ message: await sealCalendarKey(payload, [keyA.publicKey]) });
    expect(await loadCalendarKeyPayload(deps, ACCOUNT)).toEqual(payload);
    expect(server.puts).toEqual([]);
  });

  it('is MASTER_LOCKED while the key is locked, and changes nothing', async () => {
    const { server, deps } = fake({ message: await sealCalendarKey(newCalendarKeyPayload(), [keyA.publicKey]), unlocked: [] });
    await rejectsWith(loadCalendarKeyPayload(deps, ACCOUNT, { createIfMissing: true }), 'MASTER_LOCKED');
    expect(server.puts).toEqual([]);
  });

  it('makes a key only to encrypt, stores it with if_absent, and never when the server can\'t be asked', async () => {
    const { server, deps } = fake();
    await rejectsWith(loadCalendarKeyPayload(deps, ACCOUNT), 'NO_KEYS');
    expect(server.puts).toEqual([]);

    server.failGet = true;
    await rejectsWith(loadCalendarKeyPayload(deps, ACCOUNT, { createIfMissing: true }), 'SERVER_FAILED');
    expect(server.puts).toEqual([]);

    server.failGet = false;
    const made = await loadCalendarKeyPayload(deps, ACCOUNT, { createIfMissing: true });
    expect(server.puts).toHaveLength(1);
    expect(server.puts[0].ifAbsent).toBe(true);
    expect(await openCalendarKey(server.message!, [keyA.privateKey])).toEqual(made);
  });

  it('uses the key another device stored first', async () => {
    const theirs = newCalendarKeyPayload();
    const { server, deps } = fake();
    server.raceWith = await sealCalendarKey(theirs, [keyA.publicKey]);
    expect(await loadCalendarKeyPayload(deps, ACCOUNT, { createIfMissing: true })).toEqual(theirs);
    expect(server.puts).toEqual([]);
  });

  it('is kept for the signed-in account only', async () => {
    const { deps } = fake({ account: 'acc-2' });
    await rejectsWith(loadCalendarKeyPayload(deps, ACCOUNT), 'MASTER_UNAVAILABLE');
  });

  it('encrypts the key again when it finds it on other keys than the current ones', async () => {
    const payload = newCalendarKeyPayload();
    const { server, deps } = fake({ message: await sealCalendarKey(payload, [keyA.publicKey]), encryptTo: [keyB.publicKey] });
    expect(await loadCalendarKeyPayload(deps, ACCOUNT)).toEqual(payload);
    expect(server.puts).toHaveLength(1);
    expect(await openCalendarKey(server.message!, [keyB.privateKey])).toEqual(payload);
  });
});

describe('after the member\'s keys change', () => {
  it('a new key gets the calendar key; the replaced one is dropped', async () => {
    const payload = newCalendarKeyPayload();
    const { server, deps } = fake({ message: await sealCalendarKey(payload, [keyA.publicKey]), encryptTo: [keyB.publicKey], unlocked: [keyA.privateKey, keyB.privateKey] });
    expect(await keepCalendarKeyCurrent(deps)).toBe('updated');
    expect(await openCalendarKey(server.message!, [keyB.privateKey])).toEqual(payload);
    await rejectsWith(openCalendarKey(server.message!, [keyA.privateKey]), 'MASTER_LOCKED');
    expect(await keepCalendarKeyCurrent(deps)).toBe('unchanged');
  });

  it('needs a key that opens it, and something to encrypt again', async () => {
    const locked = fake({ message: await sealCalendarKey(newCalendarKeyPayload(), [keyA.publicKey]), encryptTo: [keyB.publicKey], unlocked: [keyB.privateKey] });
    expect(await keepCalendarKeyCurrent(locked.deps)).toBe('locked');
    expect(locked.server.puts).toEqual([]);
    expect(await keepCalendarKeyCurrent(fake().deps)).toBe('none');
    expect(await keepCalendarKeyCurrent(fake({ account: null }).deps)).toBe('none');
  });
});

describe('the keys the calendar key is encrypted to', () => {
  it('are the member\'s current recovery keys, else every usable key of their own', async () => {
    const usable = async (armored: string) => armored !== 'expired';
    expect(await calendarRecipients([
      { publicKeyArmored: 'recovery', recovery: true },
      { publicKeyArmored: 'replaced', recovery: true, revoked: true },
      { publicKeyArmored: 'imported' },
      { publicKeyArmored: 'expired', recovery: true },
    ], usable)).toEqual(['recovery']);
    expect(await calendarRecipients([{ publicKeyArmored: 'a' }, { publicKeyArmored: 'expired' }], usable)).toEqual(['a']);
  });

  it('leave out an expired or revoked key', async () => {
    const { privateKey } = await openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ email: 'old@mail.example' }], format: 'object' });
    const { privateKey: revoked } = await openpgp.revokeKey({ key: privateKey, format: 'object' });
    expect(await calendarRecipients([{ publicKeyArmored: revoked.toPublic().armor() }, { publicKeyArmored: keyA.publicKey }])).toEqual([keyA.publicKey]);
  });
});
