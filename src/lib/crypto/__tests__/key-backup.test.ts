// Member keys, recovery phrases and key backups (rootiest-wks
// docs/key-backup.md). The fixtures are that repository's test vectors
// (tests/vectors/key-backup/), written by openpgp 6.3.2 and checked there
// with GnuPG: a backup this app writes must look like them, and the app must
// open them.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as openpgp from 'openpgp';
import { completeWord, isValidPhrase, newRecoveryPhrase, normalizePhrase, phraseWords } from '../recovery-phrase';
import { createMemberKey, KEY_LIFETIME_SECONDS, renewalDue, renewMemberKey } from '../member-key';
import { BACKUP_COMMENT, backupFileName, buildBackup, KeyBackupFormatError, KeyBackupPhraseError, readBackup } from '../key-backup';
import { lockAll, isUnlocked, memberBackup, ownKeyFor, recoveryKeys, renewDueRecoveryKeys, replaceMemberKey, restoreBackup, setUpMemberKey, unlockedPgpKey } from '../keyring';
import { useCryptoKeysStore } from '../../../stores/crypto-keys-store';
import { useNodeCrypto } from './helpers';

const secure = vi.hoisted(() => ({ plain: new Map<string, string>(), bio: new Map<string, string>() }));

vi.mock('expo-secure-store', () => {
  const pick = (o?: { requireAuthentication?: boolean; keychainService?: string }) =>
    (o?.requireAuthentication || o?.keychainService === 'bulwark_crypto_biometric' ? secure.bio : secure.plain);
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
    canUseBiometricAuthentication: () => true,
    setItemAsync: vi.fn(async (k: string, v: string, o?: { requireAuthentication?: boolean }) => {
      pick(o).set(k, v);
    }),
    getItemAsync: vi.fn(async (k: string, o?: { requireAuthentication?: boolean }) => pick(o).get(k) ?? null),
    deleteItemAsync: vi.fn(async (k: string, o?: { keychainService?: string }) => {
      pick(o).delete(k);
    }),
  };
});

vi.mock('expo-local-authentication', () => ({ SecurityLevel: { NONE: 0 }, getEnrolledLevelAsync: vi.fn(), authenticateAsync: vi.fn() }));

const FIXTURES = path.join(__dirname, 'fixtures', 'key-backup');
const fixture = (name: string) => readFileSync(path.join(FIXTURES, name), 'utf-8');
interface Vectors {
  phrases: { entropy: string; phrase: string }[];
  invalid_phrases: string[];
  backups: { file: string; phrase: string; keys: { fingerprint: string; revoked: boolean; user_ids: string[] }[] }[];
}
const vectors = JSON.parse(fixture('vectors.json')) as Vectors;

let gpgChecked: boolean | null = null;
function hasGpg(): boolean {
  if (gpgChecked === null) {
    try {
      execFileSync('gpg', ['--version'], { stdio: 'pipe' });
      gpgChecked = true;
    } catch {
      gpgChecked = false;
    }
  }
  return gpgChecked;
}

/** Run gpg in a throwaway home (never the user's keyring). */
function gpg(args: string[], input?: string): string {
  const home = mkdtempSync(path.join(tmpdir(), 'rootiest-backup-'));
  try {
    return execFileSync('gpg', ['--homedir', home, '--batch', '--no-tty', ...args], { input, stdio: 'pipe', env: { ...process.env, LC_ALL: 'C' } }).toString();
  } finally {
    try {
      execFileSync('gpgconf', ['--homedir', home, '--kill', 'all'], { stdio: 'pipe' });
    } catch {
      // no agent started
    }
    rmSync(home, { recursive: true, force: true });
  }
}

beforeAll(() => {
  useNodeCrypto();
});

beforeEach(() => {
  secure.plain.clear();
  secure.bio.clear();
  lockAll();
  useCryptoKeysStore.setState({ keys: [] });
});

describe('recovery phrase', () => {
  it('accepts the vectors and rejects the invalid ones', () => {
    for (const v of vectors.phrases) expect(isValidPhrase(v.phrase)).toBe(true);
    for (const v of vectors.backups) expect(isValidPhrase(v.phrase)).toBe(true);
    for (const p of vectors.invalid_phrases) expect(isValidPhrase(p)).toBe(false);
  });

  it('normalizes what was typed', () => {
    const typed = `  ${vectors.phrases[1].phrase.toUpperCase().split(' ').join('   \n ')} `;
    expect(normalizePhrase(typed)).toBe(vectors.phrases[1].phrase);
    expect(isValidPhrase(typed)).toBe(true);
  });

  it('makes a new valid twelve-word phrase each time', () => {
    const a = newRecoveryPhrase();
    const b = newRecoveryPhrase();
    expect(phraseWords(a)).toHaveLength(12);
    expect(isValidPhrase(a)).toBe(true);
    expect(a).not.toBe(b);
  });

  it('completes a word from its first letters', () => {
    expect(completeWord('aban')).toEqual(['abandon']);
    expect(completeWord('ab')).toHaveLength(4);
    expect(completeWord('qqq')).toEqual([]);
  });
});

describe('the member key', () => {
  it('follows the profile', async () => {
    const date = new Date('2026-12-01T00:00:00Z');
    const armored = await createMemberKey({ name: 'Sam', emails: ['Sam@Rootiest.org', 'sam@rootiest.fyi'], passphrase: 'pass words', date });
    const key = await openpgp.readPrivateKey({ armoredKey: armored });
    expect(key.isDecrypted()).toBe(false);
    expect(key.keyPacket.version).toBe(4);
    expect(key.getAlgorithmInfo()).toMatchObject({ algorithm: 'eddsaLegacy', curve: 'ed25519Legacy' });
    expect(key.subkeys).toHaveLength(1);
    expect(key.subkeys[0].getAlgorithmInfo()).toMatchObject({ algorithm: 'ecdh', curve: 'curve25519Legacy' });
    expect(key.getUserIDs()).toEqual(['Sam <sam@rootiest.org>', 'Sam <sam@rootiest.fyi>']);
    expect(await key.getExpirationTime()).toEqual(new Date(date.getTime() + KEY_LIFETIME_SECONDS * 1000));
    const { selfCertification: self } = await key.getPrimaryUser();
    expect((self.features?.[0] ?? 0) & 0x0a).toBe(0);
  });
});

describe('key backups', () => {
  it('opens the vectors with their phrase', async () => {
    for (const v of vectors.backups) {
      const keys = await readBackup(fixture(v.file), v.phrase);
      expect(keys.map((k) => k.fingerprint)).toEqual(v.keys.map((k) => k.fingerprint.toLowerCase()));
      expect(keys.map((k) => k.revoked)).toEqual(v.keys.map((k) => k.revoked));
      for (const k of keys) expect((await openpgp.readPrivateKey({ armoredKey: k.armored })).isDecrypted()).toBe(false);
    }
  });

  it('refuses a wrong phrase', async () => {
    const [a, b] = vectors.backups;
    await expect(readBackup(fixture(a.file), b.phrase)).rejects.toBeInstanceOf(KeyBackupPhraseError);
  });

  it('refuses anything but one protected private-key block', async () => {
    const { phrase, file } = vectors.backups[0];
    const text = fixture(file);
    await expect(readBackup(text + text, phrase)).rejects.toBeInstanceOf(KeyBackupFormatError);
    const pub = (await openpgp.readPrivateKey({ armoredKey: text })).toPublic().armor();
    await expect(readBackup(pub, phrase)).rejects.toBeInstanceOf(KeyBackupFormatError);
    const open = await openpgp.decryptKey({ privateKey: await openpgp.readPrivateKey({ armoredKey: text }), passphrase: phrase });
    await expect(readBackup(open.armor(), phrase)).rejects.toBeInstanceOf(KeyBackupFormatError);
    await expect(buildBackup([open.armor()])).rejects.toBeInstanceOf(KeyBackupFormatError);
  });

  it('writes the format: one block, comment, checksum, current key first', async () => {
    const { phrase, file, keys } = vectors.backups[1];
    const inFile = await readBackup(fixture(file), phrase);
    const text = await buildBackup(inFile.map((k) => k.armored));
    expect(text.match(/-----BEGIN PGP/g)).toHaveLength(1);
    expect(text).toContain(`Comment: ${BACKUP_COMMENT}`);
    expect(text).toMatch(/\n=[A-Za-z0-9+/]{4}\n-----END PGP PRIVATE KEY BLOCK-----/);
    expect((await readBackup(text, phrase)).map((k) => k.fingerprint)).toEqual(keys.map((k) => k.fingerprint.toLowerCase()));
    expect(backupFileName(new Date('2026-12-03T10:00:00Z'))).toBe('rootiest-key-backup-2026-12-03.asc');
  });

  it.skipIf(!hasGpg())('writes a backup GnuPG imports and opens with the phrase', async () => {
    const phrase = newRecoveryPhrase();
    const armored = await createMemberKey({ name: 'Sam', emails: ['sam@rootiest.org'], passphrase: phrase });
    const text = await buildBackup([armored]);
    const out = gpg(['--import-options', 'show-only', '--with-colons', '--import'], text);
    expect(out).toMatch(/^sec:/m);
    // Exporting needs the passphrase: the phrase opens it, another does not.
    const home = mkdtempSync(path.join(tmpdir(), 'rootiest-backup-'));
    try {
      const run = (pass: string) => execFileSync('gpg', ['--homedir', home, '--batch', '--no-tty', '--pinentry-mode', 'loopback', '--passphrase', pass, '--export-secret-keys'], { stdio: 'pipe' });
      execFileSync('gpg', ['--homedir', home, '--batch', '--no-tty', '--import'], { input: text, stdio: 'pipe' });
      expect(run(phrase).length).toBeGreaterThan(0);
      expect(() => run('not the phrase')).toThrow();
    } finally {
      try {
        execFileSync('gpgconf', ['--homedir', home, '--kill', 'all'], { stdio: 'pipe' });
      } catch {
        // no agent
      }
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('set up encryption on the device', () => {
  it('makes a key, backs it up, and restores it elsewhere', async () => {
    const phrase = newRecoveryPhrase();
    const record = await setUpMemberKey({ name: 'Sam', emails: ['sam@rootiest.org'], phrase, mode: 'device' });
    expect(record).toMatchObject({ source: 'setup', recovery: true, hasPrivate: true, emails: ['sam@rootiest.org'] });
    expect(isUnlocked(record)).toBe(true);
    // The phrase is kept as the unlock mode says (here: with the device).
    expect([...secure.plain.values()]).toContain(normalizePhrase(phrase));
    expect(recoveryKeys().map((k) => k.id)).toEqual([record.id]);

    const backup = await memberBackup();
    expect((await readBackup(backup, phrase)).map((k) => k.fingerprint)).toEqual([record.id]);

    // A new device: nothing stored, then the backup restored.
    secure.plain.clear();
    lockAll();
    useCryptoKeysStore.setState({ keys: [] });
    await expect(restoreBackup(backup, newRecoveryPhrase(), 'device')).rejects.toBeInstanceOf(KeyBackupPhraseError);
    expect(useCryptoKeysStore.getState().keys).toEqual([]);
    const [restored] = await restoreBackup(backup, phrase.toUpperCase(), 'device');
    expect(restored).toMatchObject({ id: record.id, source: 'backup', recovery: true });
    expect(isUnlocked(restored)).toBe(true);
  });

  it('restores both keys of a backup with a replaced key', async () => {
    const v = vectors.backups[1];
    const restored = await restoreBackup(fixture(v.file), v.phrase, 'passphrase');
    expect(restored.map((r) => r.id)).toEqual(v.keys.map((k) => k.fingerprint.toLowerCase()));
    // With the passphrase unlock mode, the phrase is not kept: only the keys
    // (stored in chunks) are.
    expect(secure.plain.size).toBeGreaterThan(0);
    expect([...secure.plain.keys(), ...secure.bio.keys()].some((k) => k.includes('pass'))).toBe(false);
    expect([...secure.plain.keys()].every((k) => k.includes('pgp'))).toBe(true);
    expect([...secure.plain.values()]).not.toContain(v.phrase);
  });
});

describe('renewal', () => {
  const DAY = 86400 * 1000;

  it('is due with less than 180 days left', () => {
    const now = Date.parse('2026-12-03T00:00:00Z');
    expect(renewalDue(new Date(now + 179 * DAY).toISOString(), now)).toBe(true);
    expect(renewalDue(new Date(now + 181 * DAY).toISOString(), now)).toBe(false);
    expect(renewalDue(null, now)).toBe(false);
  });

  it('renews a due key for three more years, still opened by the phrase', async () => {
    const phrase = newRecoveryPhrase();
    const made = new Date('2024-06-01T00:00:00Z');
    const now = new Date('2027-04-01T00:00:00Z');
    const record = await setUpMemberKey({ name: 'Sam', emails: ['sam@rootiest.org', 'sam@rootiest.fyi'], phrase, mode: 'device', date: made });
    expect(renewalDue(record.expiration, now.getTime())).toBe(true);
    const [renewed] = await renewDueRecoveryKeys(now);
    expect(renewed.id).toBe(record.id);
    expect(Date.parse(renewed.expiration!)).toBe(now.getTime() + KEY_LIFETIME_SECONDS * 1000);
    expect(recoveryKeys()[0].expiration).toBe(renewed.expiration);
    const pub = await openpgp.readKey({ armoredKey: renewed.publicKeyArmored });
    expect(pub.getUserIDs()).toEqual(['Sam <sam@rootiest.org>', 'Sam <sam@rootiest.fyi>']);
    expect(await pub.getExpirationTime()).toEqual(new Date(renewed.expiration!));
    // The backup holds the renewed key, protected with the same phrase.
    const [inBackup] = await readBackup(await memberBackup(), phrase);
    expect(inBackup.fingerprint).toBe(record.id);
    expect(await (await openpgp.readKey({ armoredKey: inBackup.armored })).getExpirationTime()).toEqual(new Date(renewed.expiration!));
    // Nothing more to do.
    expect(await renewDueRecoveryKeys(now)).toEqual([]);
  });

  it('leaves a locked key, and never renews a revoked one', async () => {
    const phrase = newRecoveryPhrase();
    await setUpMemberKey({ name: 'Sam', emails: ['sam@rootiest.org'], phrase, mode: 'device', date: new Date('2024-06-01T00:00:00Z') });
    lockAll();
    expect(await renewDueRecoveryKeys(new Date('2027-04-01T00:00:00Z'))).toEqual([]);
    const v = vectors.backups[1];
    const revoked = await openpgp.decryptKey({ privateKey: await openpgp.readPrivateKey({ armoredKey: (await readBackup(fixture(v.file), v.phrase))[1].armored }), passphrase: v.phrase });
    await expect(renewMemberKey(revoked, v.phrase)).rejects.toThrow(/revoked/);
  });
});

describe('revoke and replace', () => {
  it('revokes the old key but keeps it for old mail, and makes a new current one', async () => {
    const phrase = newRecoveryPhrase();
    const old = await setUpMemberKey({ name: 'Sam', emails: ['sam@rootiest.org', 'sam@rootiest.me'], phrase, mode: 'device' });
    // Mail sent to the old key before the replacement.
    const oldMail = await openpgp.encrypt({ message: await openpgp.createMessage({ text: 'before' }), encryptionKeys: await openpgp.readKey({ armoredKey: old.publicKeyArmored }) });

    await expect(replaceMemberKey({ phrase: newRecoveryPhrase(), mode: 'device' })).rejects.toThrow();
    expect(recoveryKeys().map((k) => [k.id, !!k.revoked])).toEqual([[old.id, false]]);

    const { previous, current } = await replaceMemberKey({ phrase: phrase.toUpperCase(), mode: 'device' });
    expect(previous).toMatchObject({ id: old.id, revoked: true });
    expect(current.id).not.toBe(old.id);
    expect(current).toMatchObject({ recovery: true, source: 'setup', emails: ['sam@rootiest.org', 'sam@rootiest.me'] });
    expect(current.userIDs).toEqual(['Sam <sam@rootiest.org>', 'Sam <sam@rootiest.me>']);
    expect(await (await openpgp.readKey({ armoredKey: previous.publicKeyArmored })).isRevoked()).toBe(true);
    // Sign and encrypt with the new key only.
    expect(ownKeyFor('pgp', 'sam@rootiest.org')?.id).toBe(current.id);
    // The old key still opens old mail.
    const { data } = await openpgp.decrypt({ message: await openpgp.readMessage({ armoredMessage: oldMail }), decryptionKeys: unlockedPgpKey(old.id)! });
    expect(data).toBe('before');
    // The backup: the new key first, then the revoked one, both under the same phrase.
    const inBackup = await readBackup(await memberBackup(), phrase);
    expect(inBackup.map((k) => [k.fingerprint, k.revoked])).toEqual([[current.id, false], [old.id, true]]);
    // A revoked key is never renewed.
    expect(await renewDueRecoveryKeys(new Date(Date.now() + 1000 * 86400 * 1000))).toEqual([expect.objectContaining({ id: current.id })]);
  });
});
