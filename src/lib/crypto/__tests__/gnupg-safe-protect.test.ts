// Keys protected so GnuPG keeps their S2K salts and IVs intact (#56). The
// fixtures are throwaway test keys (passphrase "x"). In one the primary key's
// salt starts with ")" and a space, in the other its IV has two spaces in a
// row: gpg-agent drops a space when it stores the key, and then refuses the
// right passphrase.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as openpgp from 'openpgp';
import { hasGnupgUnsafeBytes, protectForGnupg } from '../gnupg-safe-protect';

const encryptKey = vi.hoisted(() => ({ queue: [] as unknown[] }));

vi.mock('../openpgp-module', async () => {
  const real = await vi.importActual<typeof import('openpgp')>('openpgp');
  // Hand out queued results first, so a test can force an unlucky salt.
  const mod = { ...real, encryptKey: async (opts: Parameters<typeof real.encryptKey>[0]) => (encryptKey.queue.length ? encryptKey.queue.shift() : real.encryptKey(opts)) };
  return { loadOpenPgp: async () => mod };
});

const fixture = (name: string) => readFileSync(path.join(__dirname, 'fixtures', 'gnupg-salt', name), 'utf-8');
const FIXTURE = fixture('space-after-paren.asc');
const IV_FIXTURE = fixture('space-in-iv.asc');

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

/** Import into a throwaway GnuPG home and export with the passphrase; true when GnuPG opens it. */
function gnupgOpens(armored: string, passphrase: string): boolean {
  const home = mkdtempSync(path.join(tmpdir(), 'rootiest-salt-'));
  const gpg = (args: string[], input?: string) => execFileSync('gpg', ['--homedir', home, '--batch', '--no-tty', ...args], { input, stdio: 'pipe' });
  try {
    gpg(['--import'], armored);
    return gpg(['--pinentry-mode', 'loopback', '--passphrase', passphrase, '--export-secret-keys']).length > 0;
  } catch {
    return false;
  } finally {
    try {
      execFileSync('gpgconf', ['--homedir', home, '--kill', 'all'], { stdio: 'pipe' });
    } catch {
      // no agent
    }
    rmSync(home, { recursive: true, force: true });
  }
}

const unlockedFixture = async () => openpgp.decryptKey({ privateKey: await openpgp.readPrivateKey({ armoredKey: FIXTURE }), passphrase: 'x' });

describe('GnuPG-safe key protection', () => {
  it('spots a salt with a space in it', async () => {
    expect(hasGnupgUnsafeBytes(await openpgp.readPrivateKey({ armoredKey: FIXTURE }))).toBe(true);
  });

  it('spots an IV with a space in it, when no salt has one', async () => {
    const key = await openpgp.readPrivateKey({ armoredKey: IV_FIXTURE });
    const packets = [key.keyPacket, ...key.subkeys.map((s) => s.keyPacket)] as unknown as { s2k: { salt: Uint8Array } }[];
    expect(packets.some((p) => p.s2k.salt.includes(0x20))).toBe(false);
    expect(hasGnupgUnsafeBytes(key)).toBe(true);
  });

  it.skipIf(!hasGpg()).each([['salt', FIXTURE], ['IV', IV_FIXTURE]])('the %s fixture really is one GnuPG cannot open', (_what, armored) => {
    expect(gnupgOpens(armored, 'x')).toBe(false);
  });

  it.each([['a salt', FIXTURE], ['an IV', IV_FIXTURE]])('protects again when %s has a space', async (_what, armored) => {
    const unlocked = await unlockedFixture();
    encryptKey.queue.push(await openpgp.readPrivateKey({ armoredKey: armored }));
    const key = await protectForGnupg(unlocked, 'x');
    expect(encryptKey.queue).toHaveLength(0);
    expect(hasGnupgUnsafeBytes(key)).toBe(false);
    expect(key.isDecrypted()).toBe(false);
    // The unlocked key it started from stays unlocked.
    expect(unlocked.isDecrypted()).toBe(true);
  });

  it.skipIf(!hasGpg())('gives a key GnuPG opens with the passphrase', async () => {
    const key = await protectForGnupg(await unlockedFixture(), 'x');
    expect(gnupgOpens(key.armor(), 'x')).toBe(true);
  });
});
