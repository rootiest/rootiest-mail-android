// Managed keys (rootiest-wks docs/key-backup.md, "Managed keys",
// rootiest/rootiest-wks#21): the member's key is protected with a phrase
// rootiest-wks makes, which it hands out after a fresh RootiestID sign-in
// (key-release-sign-in.ts). Everything else is a recovery key as usual: the
// same backup, renewal and publishing, and the phrase is kept on the device
// only the way "Unlock your keys" says (fingerprint or face, or with the
// device), as any passphrase is. With "Type the passphrase", each unlock is a
// sign-in.
//
// Switching follows the spec's order. Managed to own: unlock (one sign-in,
// which also gives a one-time change token), show and save a new phrase,
// move every key to it, store the backup, and only then turn managed mode
// off. Own to managed: the member's phrase once, turn managed mode on (one
// sign-in), move every key to the managed phrase, store the backup.

import {
  disableManaged, enableManaged, fetchReleaseStatus, KeyReleaseError, releasePhrase,
  type Released, type ReleaseStatus, type SignInProof,
} from '../../api/key-release-server';
import { serverBackupAvailable, storeServerBackup } from '../../api/key-backup-server';
import { jmapClient } from '../../api/jmap-client';
import type { PgpKeyRecord } from '../../stores/crypto-keys-store';
import { signInToRootiestId } from './key-release-sign-in';
import { changeRecoveryPhrase, checkRecoveryPhrase, memberBackup, recoveryKeys, restoreBackup, unlockRecoveryKeys, type KeyUnlockMode } from './keyring';
import { readStoredMail } from './stored-mail';

// Kept per signed-in account: the app switches between accounts.
const statuses = new Map<string, ReleaseStatus>();
const loading = new Map<string, Promise<ReleaseStatus>>();
const account = () => jmapClient.username ?? '';

/** Does this account have the key service at all (Rootiest's mail server, a token sign-in)? */
export function managedKeysPossible(): boolean {
  return serverBackupAvailable();
}

/**
 * Whether managed keys are offered and whether the member's key is managed,
 * asked once and kept (`refresh` asks again).
 */
export async function releaseStatus(refresh = false): Promise<ReleaseStatus> {
  const who = account();
  const have = statuses.get(who);
  if (have && !refresh) return have;
  let pending = loading.get(who);
  if (!pending || refresh) {
    pending = fetchReleaseStatus()
      .then((status) => { statuses.set(who, status); return status; })
      .finally(() => { loading.delete(who); });
    loading.set(who, pending);
  }
  return pending;
}

/** The status read for this account, updated after a change here. */
function remember(change: Partial<ReleaseStatus>): void {
  const have = statuses.get(account());
  if (have) statuses.set(account(), { ...have, ...change });
}

/** Are the member's keys here protected with the managed phrase? */
export function keysAreManaged(): boolean {
  return recoveryKeys().some((k) => k.managed);
}

async function signIn(): Promise<SignInProof> {
  const status = statuses.get(account()) ?? (await releaseStatus());
  if (!status.available || !status.signIn) throw new KeyReleaseError(404, 'not_available');
  return signInToRootiestId(status.signIn);
}

/** Sign in, and get the managed phrase (and a change token). */
export async function releaseManagedPhrase(): Promise<Released> {
  return releasePhrase(await signIn());
}

/**
 * Unlock the member's keys with a sign-in, keeping the phrase as `mode`
 * says. Resolves with how many opened.
 */
export async function unlockManagedKeys(mode: KeyUnlockMode, prompt?: string): Promise<number> {
  const { phrase } = await releaseManagedPhrase();
  return unlockRecoveryKeys(phrase, mode, prompt);
}

/**
 * Restore a managed key's backup with a sign-in. Rejects with
 * KeyBackupPhraseError when the managed phrase doesn't open it (a backup
 * still under the member's own phrase): ask for that phrase then.
 */
export async function restoreManagedBackup(backup: string, mode: KeyUnlockMode, prompt?: string): Promise<PgpKeyRecord[]> {
  const { phrase } = await releaseManagedPhrase();
  return restoreBackup(backup, phrase, mode, prompt, { managed: true });
}

/** Set up with a managed key: sign in, turn managed mode on, and get the phrase to make the key with. */
export async function startManagedSetup(): Promise<string> {
  const { phrase } = await enableManaged(await signIn());
  remember({ managed: true });
  return phrase;
}

/**
 * Turn managed mode off. Without `changeToken`, a sign-in gets one. Nothing
 * may depend on the managed phrase any more: the keys and the backup on the
 * server are under another phrase, or there are none.
 */
export async function turnOffManaged(changeToken?: string | null): Promise<void> {
  let token = changeToken ?? null;
  if (!token) token = (await releaseManagedPhrase()).changeToken;
  if (!token) throw new KeyReleaseError(0, 'no_change_token');
  try {
    await disableManaged(token);
  } catch (err) {
    // An old token (more than ten minutes, or used): one more sign-in.
    if (!(err instanceof KeyReleaseError) || err.code !== 'bad_change_token' || !changeToken) throw err;
    const fresh = (await releaseManagedPhrase()).changeToken;
    if (!fresh) throw err;
    await disableManaged(fresh);
  }
  remember({ managed: false, since: null });
}

export interface SwitchOutcome {
  /** Stored mail is still encrypted with the member's key (after switching to managed: offer to stop). */
  storedMailOn: boolean;
}

/**
 * Own to managed: `ownPhrase` must open the current key (KeyBackupPhraseError,
 * before any sign-in). Then one sign-in turns managed mode on, every key
 * moves to the managed phrase, and the backup is stored. When storing fails,
 * the keys here are managed already and the error is thrown: store the
 * backup again (a new device restoring the old backup asks for the old
 * phrase meanwhile).
 */
export async function switchToManaged(ownPhrase: string, mode: KeyUnlockMode, prompt?: string, onSignedIn?: () => void): Promise<SwitchOutcome> {
  await checkRecoveryPhrase(ownPhrase);
  const { phrase } = await enableManaged(await signIn());
  remember({ managed: true });
  onSignedIn?.();
  await changeRecoveryPhrase({ oldPhrase: ownPhrase, newPhrase: phrase, managed: true, mode, prompt });
  await storeServerBackup(await memberBackup());
  return { storedMailOn: await storedMailOn() };
}

/**
 * Managed to own, first half: one sign-in gives the phrase and the change
 * token. Rejects with KeyBackupPhraseError when the managed phrase doesn't
 * open the current key.
 */
export async function beginSwitchToOwn(): Promise<Released> {
  const released = await releaseManagedPhrase();
  await checkRecoveryPhrase(released.phrase);
  return released;
}

/**
 * Managed to own, second half, once the member has saved `newPhrase`: every
 * key moves to it, the backup is stored, and managed mode is turned off.
 * When storing the backup fails, managed mode stays on and the error is
 * thrown; finishSwitchToOwn then completes it.
 */
export async function completeSwitchToOwn(released: Released, newPhrase: string, mode: KeyUnlockMode, prompt?: string): Promise<void> {
  await changeRecoveryPhrase({ oldPhrase: released.phrase, newPhrase, managed: false, mode, prompt });
  await finishSwitchToOwn(released.changeToken);
}

/**
 * The end of managed to own, also after it stopped halfway (the keys here
 * are the member's own, the server still manages): store the backup, then
 * turn managed mode off (a sign-in when the token is missing or too old).
 */
export async function finishSwitchToOwn(changeToken?: string | null): Promise<void> {
  await storeServerBackup(await memberBackup());
  await turnOffManaged(changeToken);
}

async function storedMailOn(): Promise<boolean> {
  try {
    // `other`: a key chosen by hand, not the member's own; left alone.
    const { state } = await readStoredMail();
    return state !== 'off' && state !== 'other';
  } catch {
    return false;
  }
}
