import { describe, it, expect, vi, beforeEach } from 'vitest';

// Switching modes in the spec's order (rootiest-wks docs/key-backup.md,
// "Switching"): the new backup is stored before managed mode is turned off,
// an old change token takes one more sign-in, and a wrong phrase stops
// before any sign-in. The keyring and the services are stand-ins here; the
// keyring's own part is in key-backup.test.ts.

const calls = vi.hoisted(() => [] as string[]);
const server = vi.hoisted(() => ({
  status: { available: true, managed: false, since: null, signIn: { authorizeUrl: 'https://auth/authorize', clientId: 'wks', scope: 'openid profile' } },
  disableFails: 0,
  storeFails: false,
}));

vi.mock('../../../api/jmap-client', () => ({ jmapClient: { username: 'sam@rootiest.org' } }));
vi.mock('../../../api/key-release-server', async (orig) => {
  const real = await orig<typeof import('../../../api/key-release-server')>();
  return {
    ...real,
    fetchReleaseStatus: vi.fn(async () => { calls.push('status'); return server.status; }),
    enableManaged: vi.fn(async () => { calls.push('enable'); return { phrase: 'managed phrase', since: 'now', changeToken: null, changeTokenExpires: null }; }),
    releasePhrase: vi.fn(async () => { calls.push('release'); return { phrase: 'managed phrase', since: 'then', changeToken: `token-${calls.length}`, changeTokenExpires: 'soon' }; }),
    disableManaged: vi.fn(async (token: string) => {
      calls.push(`disable:${token}`);
      if (server.disableFails > 0) { server.disableFails--; throw new real.KeyReleaseError(403, 'bad_change_token'); }
    }),
  };
});
vi.mock('../../../api/key-backup-server', () => ({
  serverBackupAvailable: () => true,
  storeServerBackup: vi.fn(async () => {
    calls.push('store');
    if (server.storeFails) throw new Error('store failed');
    return { fingerprints: [], updated: 'now' };
  }),
}));
vi.mock('../key-release-sign-in', () => ({ signInToRootiestId: vi.fn(async () => { calls.push('sign-in'); return { code: 'c', verifier: 'v', nonce: 'n', redirectUri: 'r' }; }) }));
vi.mock('../stored-mail', () => ({ readStoredMail: vi.fn(async () => ({ state: 'on' })) }));
vi.mock('../keyring', async () => {
  const { KeyBackupPhraseError } = await import('../key-backup');
  return {
    checkRecoveryPhrase: vi.fn(async (phrase: string) => { calls.push('check'); if (phrase === 'wrong') throw new KeyBackupPhraseError(); }),
    changeRecoveryPhrase: vi.fn(async (o: { newPhrase: string; managed: boolean }) => { calls.push(`move:${o.managed ? 'managed' : 'own'}`); return []; }),
    memberBackup: vi.fn(async () => 'BACKUP'),
    recoveryKeys: vi.fn(() => []),
    restoreBackup: vi.fn(async () => []),
    unlockRecoveryKeys: vi.fn(async () => 1),
  };
});

import { completeSwitchToOwn, beginSwitchToOwn, finishSwitchToOwn, releaseStatus, switchToManaged, turnOffManaged } from '../managed-key';
import { KeyBackupPhraseError } from '../key-backup';

beforeEach(async () => {
  calls.length = 0;
  server.disableFails = 0;
  server.storeFails = false;
  await releaseStatus(true);
  calls.length = 0;
});

describe('switching to a managed key', () => {
  it('checks the phrase, signs in once, moves the keys, then stores the backup', async () => {
    const onSignedIn = vi.fn();
    const outcome = await switchToManaged('own phrase', 'device', undefined, onSignedIn);
    expect(calls).toEqual(['check', 'sign-in', 'enable', 'move:managed', 'store']);
    expect(onSignedIn).toHaveBeenCalledOnce();
    // Stored mail still encrypted with the member's key: the screen offers to stop it.
    expect(outcome.storedMailOn).toBe(true);
  });

  it('never signs in with a wrong phrase', async () => {
    await expect(switchToManaged('wrong', 'device')).rejects.toBeInstanceOf(KeyBackupPhraseError);
    expect(calls).toEqual(['check']);
  });
});

describe('switching to your own key', () => {
  it('stores the new backup before turning managed mode off, with the unlock\'s token', async () => {
    const released = await beginSwitchToOwn();
    expect(calls).toEqual(['sign-in', 'release', 'check']);
    calls.length = 0;
    await completeSwitchToOwn(released, 'new phrase', 'passphrase');
    expect(calls).toEqual(['move:own', 'store', `disable:${released.changeToken}`]);
  });

  it('keeps managed mode on when the backup can\'t be stored', async () => {
    const released = await beginSwitchToOwn();
    calls.length = 0;
    server.storeFails = true;
    await expect(completeSwitchToOwn(released, 'new phrase', 'passphrase')).rejects.toThrow('store failed');
    expect(calls).toEqual(['move:own', 'store']);
  });

  it('signs in once more when the change token is too old', async () => {
    server.disableFails = 1;
    await finishSwitchToOwn('old-token');
    expect(calls[0]).toBe('store');
    expect(calls.slice(1)).toEqual(['disable:old-token', 'sign-in', 'release', expect.stringMatching(/^disable:token-/)]);
  });

  it('gets a token with a sign-in when it has none', async () => {
    await turnOffManaged();
    expect(calls).toEqual(['sign-in', 'release', expect.stringMatching(/^disable:token-/)]);
  });
});
