// App lock (Settings > Security > App lock): a fingerprint, face or the
// device PIN when the app opens and when it comes back after a while in the
// background. components/AppLockGate shows the lock; this is the check and
// the timing.

import * as LocalAuthentication from 'expo-local-authentication';

let checking = false;

/** True while the app's own check is up: the device PIN screen sends the app to the background, which must not lock it again. */
export function appLockChecking(): boolean {
  return checking;
}

/** Whether the device has something to check: a screen lock, or a fingerprint or face. */
export async function canLockApp(): Promise<boolean> {
  try {
    return (await LocalAuthentication.getEnrolledLevelAsync()) !== LocalAuthentication.SecurityLevel.NONE;
  } catch {
    return false;
  }
}

/** Ask for a fingerprint, face or the device PIN; resolves whether it passed. */
export async function checkAppLock(promptMessage: string): Promise<boolean> {
  if (checking) return false;
  checking = true;
  try {
    const result = await LocalAuthentication.authenticateAsync({ promptMessage, disableDeviceFallback: false });
    return result.success;
  } catch {
    return false;
  } finally {
    // The return from the PIN screen arrives just after the answer.
    setTimeout(() => { checking = false; }, 1000);
  }
}

/** Should the app lock on coming back, having gone to the background at `since`? */
export function lockDue(since: number | null, now: number, afterSeconds: number): boolean {
  return since != null && now - since >= afterSeconds * 1000;
}
