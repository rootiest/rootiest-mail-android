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
import { completeWord, isValidPhrase, newRecoveryPhrase, normalizePhrase, phraseWords, readPhrase } from '../recovery-phrase';
import { createMemberKey, KEY_LIFETIME_SECONDS, renewalDue, renewMemberKey } from '../member-key';
import { BACKUP_COMMENT, backupFileName, buildBackup, KeyBackupFormatError, KeyBackupPhraseError, readBackup } from '../key-backup';
import { changeRecoveryPhrase, checkRecoveryPhrase, lockAll, isUnlocked, memberBackup, ownKeyFor, recoveryKeys, renewDueRecoveryKeys, replaceMemberKey, restoreBackup, setUpMemberKey, unlockedPgpKey, unlockRecoveryKeys } from '../keyring';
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

describe('typed phrases (entry.json)', () => {
  const entry = JSON.parse(fixture('entry.json')) as {
    accepted: { description: string; typed: string; phrase: string }[];
    rejected: { description: string; typed: string }[];
  };

  it.each(entry.accepted.map((v) => [v.description, v] as const))('reads %s', (_d, v) => {
    expect(readPhrase(v.typed)).toBe(v.phrase);
    expect(normalizePhrase(v.typed)).toBe(v.phrase);
    expect(isValidPhrase(v.typed)).toBe(true);
  });

  it.each(entry.rejected.map((v) => [v.description, v] as const))('refuses %s', (_d, v) => {
    expect(readPhrase(v.typed)).toBeNull();
    expect(isValidPhrase(v.typed)).toBe(false);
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
  /** Does `phrase` open the private key stored for `id`? */
  async function opens(id: string, phrase: string): Promise<boolean> {
    const stored = [...secure.plain.entries()].filter(([k]) => k.startsWith(`bulwark_crypto_pgp.${id}.`) && !k.endsWith('.n'))
      .sort(([a], [b]) => Number(a.split('.').pop()) - Number(b.split('.').pop()))
      .map(([, v]) => v).join('');
    const key = await openpgp.readPrivateKey({ armoredKey: stored });
    return openpgp.decryptKey({ privateKey: key, passphrase: phrase }).then(() => true, () => false);
  }

  /** Every saved passphrase, wherever it is kept. */
  const savedPhrases = () => [...secure.plain.entries(), ...secure.bio.entries()].filter(([k]) => k.includes('pass.') && !k.endsWith('.n')).map(([, v]) => v);

  it('revokes the old key but keeps it for old mail, and makes a new current one under a new phrase', async () => {
    const phrase = newRecoveryPhrase();
    const next = newRecoveryPhrase();
    const old = await setUpMemberKey({ name: 'Sam', emails: ['sam@rootiest.org', 'sam@rootiest.me'], phrase, mode: 'device' });
    // Mail sent to the old key before the replacement.
    const oldMail = await openpgp.encrypt({ message: await openpgp.createMessage({ text: 'before' }), encryptionKeys: await openpgp.readKey({ armoredKey: old.publicKeyArmored }) });

    const { previous, current } = await replaceMemberKey({ oldPhrase: phrase.toUpperCase(), newPhrase: next, mode: 'device' });
    expect(previous).toMatchObject({ id: old.id, revoked: true });
    expect(current.id).not.toBe(old.id);
    expect(current).toMatchObject({ recovery: true, source: 'setup', emails: ['sam@rootiest.org', 'sam@rootiest.me'] });
    expect(current.userIDs).toEqual(['Sam <sam@rootiest.org>', 'Sam <sam@rootiest.me>']);
    expect(await (await openpgp.readKey({ armoredKey: previous.publicKeyArmored })).isRevoked()).toBe(true);
    expect(isUnlocked(current)).toBe(true);
    // Sign and encrypt with the new key only.
    expect(ownKeyFor('pgp', 'sam@rootiest.org')?.id).toBe(current.id);
    // The old key still opens old mail.
    const { data } = await openpgp.decrypt({ message: await openpgp.readMessage({ armoredMessage: oldMail }), decryptionKeys: unlockedPgpKey(old.id)! });
    expect(data).toBe('before');
    // A revoked key is never renewed.
    expect(await renewDueRecoveryKeys(new Date(Date.now() + 1000 * 86400 * 1000))).toEqual([expect.objectContaining({ id: current.id })]);
  });

  it('moves every key to the new phrase, and the old phrase opens none', async () => {
    const first = newRecoveryPhrase();
    const second = newRecoveryPhrase();
    const third = newRecoveryPhrase();
    const a = await setUpMemberKey({ name: 'Sam', emails: ['sam@rootiest.org'], phrase: first, mode: 'device', date: new Date('2026-01-01T00:00:00Z') });
    const { current: b } = await replaceMemberKey({ oldPhrase: first, newPhrase: second, mode: 'device', date: new Date('2026-02-01T00:00:00Z') });
    const { current: c } = await replaceMemberKey({ oldPhrase: second, newPhrase: third, mode: 'device', date: new Date('2026-03-01T00:00:00Z') });

    for (const id of [a.id, b.id, c.id]) {
      expect(await opens(id, third)).toBe(true);
      expect(await opens(id, first)).toBe(false);
      expect(await opens(id, second)).toBe(false);
    }
    // The saved passphrases (with the device) are the new phrase only, one per key.
    expect(savedPhrases()).toEqual([third, third, third]);

    // The backup opens with the new phrase only, the current key first, then the replaced ones, newest first.
    const backup = await memberBackup();
    const inBackup = await readBackup(backup, third);
    expect(inBackup.map((k) => [k.fingerprint, k.revoked])).toEqual([[c.id, false], [b.id, true], [a.id, true]]);
    await expect(readBackup(backup, first)).rejects.toBeInstanceOf(KeyBackupPhraseError);
    await expect(readBackup(backup, second)).rejects.toBeInstanceOf(KeyBackupPhraseError);
  });

  it('keeps the new phrase behind a fingerprint for every key, and none in passphrase mode', async () => {
    const phrase = newRecoveryPhrase();
    const next = newRecoveryPhrase();
    await setUpMemberKey({ name: 'Sam', emails: ['sam@rootiest.org'], phrase, mode: 'biometric' });
    await replaceMemberKey({ oldPhrase: phrase, newPhrase: next, mode: 'biometric' });
    expect([...secure.bio.values()].sort()).toEqual([next, next]);
    expect(savedPhrases()).not.toContain(phrase);

    const last = newRecoveryPhrase();
    await replaceMemberKey({ oldPhrase: next, newPhrase: last, mode: 'passphrase' });
    expect(savedPhrases()).toEqual([]);
  });

  it('changes nothing with a wrong current phrase', async () => {
    const phrase = newRecoveryPhrase();
    const old = await setUpMemberKey({ name: 'Sam', emails: ['sam@rootiest.org'], phrase, mode: 'device' });
    const keysBefore = useCryptoKeysStore.getState().keys;
    const plainBefore = new Map(secure.plain);

    await expect(checkRecoveryPhrase(newRecoveryPhrase())).rejects.toBeInstanceOf(KeyBackupPhraseError);
    await expect(replaceMemberKey({ oldPhrase: newRecoveryPhrase(), newPhrase: newRecoveryPhrase(), mode: 'device' })).rejects.toBeInstanceOf(KeyBackupPhraseError);
    expect(useCryptoKeysStore.getState().keys).toBe(keysBefore);
    expect(secure.plain).toEqual(plainBefore);
    expect(recoveryKeys().map((k) => [k.id, !!k.revoked])).toEqual([[old.id, false]]);
    expect(await opens(old.id, phrase)).toBe(true);
    // The right phrase passes the check; the new one must be a valid phrase and a new one.
    await expect(checkRecoveryPhrase(` ${phrase.toUpperCase()} `)).resolves.toBeUndefined();
    await expect(replaceMemberKey({ oldPhrase: phrase, newPhrase: phrase, mode: 'device' })).rejects.toThrow(/differ/);
    await expect(replaceMemberKey({ oldPhrase: phrase, newPhrase: 'not a phrase', mode: 'device' })).rejects.toThrow(/not valid/);
    expect(secure.plain).toEqual(plainBefore);
  });
});

describe('managed keys (rootiest-wks #21)', () => {
  // The managed phrase of rootiest-wks's test vector (docs/key-backup.md, "The managed phrase").
  const MANAGED = 'claw drama code topple matrix trophy medal combine sudden device custom caught';

  async function opens(id: string, phrase: string): Promise<boolean> {
    const stored = [...secure.plain.entries()].filter(([k]) => k.startsWith(`bulwark_crypto_pgp.${id}.`) && !k.endsWith('.n'))
      .sort(([a], [b]) => Number(a.split('.').pop()) - Number(b.split('.').pop()))
      .map(([, v]) => v).join('');
    const key = await openpgp.readPrivateKey({ armoredKey: stored });
    return openpgp.decryptKey({ privateKey: key, passphrase: phrase }).then(() => true, () => false);
  }
  const savedPhrases = () => [...secure.plain.entries(), ...secure.bio.entries()].filter(([k]) => k.includes('pass.') && !k.endsWith('.n')).map(([, v]) => v);

  it('the managed phrase is a recovery phrase like any other', () => {
    expect(isValidPhrase(MANAGED)).toBe(true);
    expect(normalizePhrase(MANAGED)).toBe(MANAGED);
  });

  it('sets up and restores a managed key with the managed phrase', async () => {
    const record = await setUpMemberKey({ name: 'Sam', emails: ['sam@rootiest.org'], phrase: MANAGED, managed: true, mode: 'passphrase' });
    expect(record).toMatchObject({ recovery: true, managed: true });
    const backup = await memberBackup();
    expect((await readBackup(backup, MANAGED)).map((k) => k.fingerprint)).toEqual([record.id]);

    secure.plain.clear();
    lockAll();
    useCryptoKeysStore.setState({ keys: [] });
    const [restored] = await restoreBackup(backup, MANAGED, 'passphrase', undefined, { managed: true });
    expect(restored).toMatchObject({ id: record.id, managed: true });
    expect(isUnlocked(restored)).toBe(true);
  });

  it('switches every key to the managed phrase and back, nothing revoked', async () => {
    const own = newRecoveryPhrase();
    const a = await setUpMemberKey({ name: 'Sam', emails: ['sam@rootiest.org'], phrase: own, mode: 'device', date: new Date('2026-01-01T00:00:00Z') });
    const next = newRecoveryPhrase();
    const { current: b } = await replaceMemberKey({ oldPhrase: own, newPhrase: next, mode: 'device', date: new Date('2026-02-01T00:00:00Z') });

    const toManaged = await changeRecoveryPhrase({ oldPhrase: next, newPhrase: MANAGED, managed: true, mode: 'device' });
    expect(toManaged.map((r) => [r.id, r.managed])).toEqual([[b.id, true], [a.id, true]]);
    for (const id of [a.id, b.id]) {
      expect(await opens(id, MANAGED)).toBe(true);
      expect(await opens(id, next)).toBe(false);
    }
    expect(savedPhrases()).toEqual([MANAGED, MANAGED]);
    expect(recoveryKeys().map((k) => [k.id, !!k.revoked])).toEqual([[b.id, false], [a.id, true]]);
    expect((await readBackup(await memberBackup(), MANAGED)).length).toBe(2);

    const mine = newRecoveryPhrase();
    const toOwn = await changeRecoveryPhrase({ oldPhrase: MANAGED, newPhrase: mine, managed: false, mode: 'passphrase' });
    expect(toOwn.every((r) => r.managed === undefined)).toBe(true);
    for (const id of [a.id, b.id]) expect(await opens(id, mine)).toBe(true);
    // With "Type the passphrase", no phrase is kept, the managed one least of all.
    expect(savedPhrases()).toEqual([]);
  });

  it('changes nothing when the old phrase doesn\'t open the keys', async () => {
    const own = newRecoveryPhrase();
    const record = await setUpMemberKey({ name: 'Sam', emails: ['sam@rootiest.org'], phrase: own, mode: 'device' });
    const before = new Map(secure.plain);
    await expect(changeRecoveryPhrase({ oldPhrase: newRecoveryPhrase(), newPhrase: MANAGED, managed: true, mode: 'device' })).rejects.toBeInstanceOf(KeyBackupPhraseError);
    expect(secure.plain).toEqual(before);
    expect(recoveryKeys()[0].managed).toBeUndefined();
    expect(await opens(record.id, own)).toBe(true);
  });

  it('replaces a managed key under the same managed phrase', async () => {
    const old = await setUpMemberKey({ name: 'Sam', emails: ['sam@rootiest.org'], phrase: MANAGED, managed: true, mode: 'device' });
    await expect(replaceMemberKey({ oldPhrase: MANAGED, newPhrase: MANAGED, mode: 'device' })).rejects.toThrow(/differ/);
    const { previous, current } = await replaceMemberKey({ oldPhrase: MANAGED, newPhrase: MANAGED, managed: true, mode: 'device' });
    expect(previous).toMatchObject({ id: old.id, revoked: true, managed: true });
    expect(current).toMatchObject({ managed: true });
    expect(await opens(current.id, MANAGED)).toBe(true);
  });

  it('unlocks every key with the phrase from one sign-in', async () => {
    const a = await setUpMemberKey({ name: 'Sam', emails: ['sam@rootiest.org'], phrase: MANAGED, managed: true, mode: 'passphrase' });
    const { current: b } = await replaceMemberKey({ oldPhrase: MANAGED, newPhrase: MANAGED, managed: true, mode: 'passphrase' });
    lockAll();
    expect(await unlockRecoveryKeys(newRecoveryPhrase(), 'passphrase')).toBe(0);
    expect(isUnlocked(a) || isUnlocked(b)).toBe(false);
    expect(await unlockRecoveryKeys(MANAGED, 'device')).toBe(2);
    expect(isUnlocked(a) && isUnlocked(b)).toBe(true);
    expect(savedPhrases()).toEqual([MANAGED, MANAGED]);
  });
});
