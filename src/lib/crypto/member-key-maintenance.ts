// Keeping a member's own key current (rootiest-wks docs/key-backup.md,
// "Renewal"): when keys are unlocked and one has less than 180 days left, it
// is renewed for three more years, published again for its addresses, put in
// place of the server's copy if stored mail is encrypted with it
// (lib/crypto/stored-mail.ts), the calendar key encrypted to it
// (lib/crypto/calendar), and the server copy of the backup refreshed if the
// member keeps one. Runs at
// most once an hour; a key that can't be renewed now (locked, phrase not
// known this session) is tried on a later unlock.

import { memberBackup, onUnlockChange, renewDueRecoveryKeys } from './keyring';
import { publishMemberKey } from './encryption-setup';
import type { SmimeCertRecord } from '../../stores/crypto-keys-store';

const MIN_INTERVAL_MS = 60 * 60 * 1000;
let running = false;
let lastRun = 0;

/** Renew what is due, then republish it, keep stored-mail encryption on it, and refresh the server backup. */
export async function maintainMemberKeys(now = new Date()): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    const renewed = await renewDueRecoveryKeys(now);
    if (!renewed.length) return 0;
    const [{ getIdentities }, server] = await Promise.all([
      import('../../api/identity'),
      import('../../api/key-backup-server'),
    ]);
    const identities = await getIdentities();
    for (const record of renewed) await publishMemberKey(record, identities);
    try {
      const { keepStoredMailKeyCurrent } = await import('./stored-mail');
      await keepStoredMailKeyCurrent();
    } catch (err) {
      // The settings show the server's copy as behind until it is updated.
      console.warn('[member-key] the key for stored mail was not updated', err instanceof Error ? err.message : err);
    }
    const { keepCalendarKeyCurrentNow } = await import('./calendar/calendar-encryption');
    await keepCalendarKeyCurrentNow();
    if (server.serverBackupAvailable() && (await server.fetchServerBackup())) {
      await server.storeServerBackup(await memberBackup());
    }
    return renewed.length;
  } catch (err) {
    console.warn('[member-key] renewal did not finish', err instanceof Error ? err.message : err);
    return 0;
  } finally {
    running = false;
  }
}

let syncingSmime = false;

/**
 * S/MIME keys into the server backup (lib/crypto/smime-key-backup.ts): with
 * the recovery phrase known this session, make the entry of each own key
 * that is unlocked and not kept yet, and store the new ones. Resolves with
 * the number made.
 */
export async function keepSmimeBackupCurrent(): Promise<number> {
  if (syncingSmime) return 0;
  syncingSmime = true;
  try {
    const keyring = await import('./keyring');
    const phrase = keyring.recoveryPhraseInSession();
    if (!phrase) return 0;
    const backup = await import('./smime-key-backup');
    const records = keyring.ownKeys('smime').filter((r): r is SmimeCertRecord => r.kind === 'smime');
    const made = await backup.keepEntries(records, (id) => keyring.unlockedSmimeKey(id)?.pkcs8, phrase);
    if (made) await (await import('../../api/key-backup-server')).refreshSmimeInBackup();
    return made;
  } catch (err) {
    console.warn('[member-key] S/MIME keys were not added to the backup', err instanceof Error ? err.message : err);
    return 0;
  } finally {
    syncingSmime = false;
  }
}

/** Look for due keys, and S/MIME keys for the backup, whenever keys are unlocked, while signed in. Returns a stop function. */
export function startMemberKeyMaintenance(): () => void {
  return onUnlockChange(() => {
    void keepSmimeBackupCurrent();
    if (Date.now() - lastRun < MIN_INTERVAL_MS) return;
    lastRun = Date.now();
    void maintainMemberKeys();
  });
}
