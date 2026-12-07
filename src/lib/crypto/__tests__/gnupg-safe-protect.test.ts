// Keys protected so GnuPG keeps their S2K salts intact (#56). The fixture is
// a throwaway test key (passphrase "x") whose primary key salt starts with
// ")" and a space: gpg-agent drops that space when it stores the key, and
// then refuses the right passphrase.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as openpgp from 'openpgp';
import { hasGnupgUnsafeSalt, protectForGnupg } from '../gnupg-safe-protect';

const encryptKey = vi.hoisted(() => ({ queue: [] as unknown[] }));

vi.mock('../openpgp-module', async () => {
  const real = await vi.importActual<typeof import('openpgp')>('openpgp');
  // Hand out queued results first, so a test can force an unlucky salt.
  const mod = { ...real, encryptKey: async (opts: Parameters<typeof real.encryptKey>[0]) => (encryptKey.queue.length ? encryptKey.queue.shift() : real.encryptKey(opts)) };
  return { loadOpenPgp: async () => mod };
});

const FIXTURE = readFileSync(path.join(__dirname, 'fixtures', 'gnupg-salt', 'space-after-paren.asc'), 'utf-8');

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
    expect(hasGnupgUnsafeSalt(await openpgp.readPrivateKey({ armoredKey: FIXTURE }))).toBe(true);
  });

  it.skipIf(!hasGpg())('the fixture really is one GnuPG cannot open', () => {
    expect(gnupgOpens(FIXTURE, 'x')).toBe(false);
  });

  it('protects again when a salt has a space', async () => {
    const unlocked = await unlockedFixture();
    encryptKey.queue.push(await openpgp.readPrivateKey({ armoredKey: FIXTURE }));
    const key = await protectForGnupg(unlocked, 'x');
    expect(encryptKey.queue).toHaveLength(0);
    expect(hasGnupgUnsafeSalt(key)).toBe(false);
    expect(key.isDecrypted()).toBe(false);
    // The unlocked key it started from stays unlocked.
    expect(unlocked.isDecrypted()).toBe(true);
  });

  it.skipIf(!hasGpg())('gives a key GnuPG opens with the passphrase', async () => {
    const key = await protectForGnupg(await unlockedFixture(), 'x');
    expect(gnupgOpens(key.armor(), 'x')).toBe(true);
  });
});
