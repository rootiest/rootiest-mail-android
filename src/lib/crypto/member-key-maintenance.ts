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

/** Look for due keys whenever keys are unlocked, while signed in. Returns a stop function. */
export function startMemberKeyMaintenance(): () => void {
  return onUnlockChange(() => {
    if (Date.now() - lastRun < MIN_INTERVAL_MS) return;
    lastRun = Date.now();
    void maintainMemberKeys();
  });
}
