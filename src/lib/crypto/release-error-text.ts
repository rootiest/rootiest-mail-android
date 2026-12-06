// What to tell the member when a managed key's sign-in or release fails
// (rootiest-wks #21). The webmail's Encryption plugin says the same.

import { KeyReleaseError } from '../../api/key-release-server';
import { SignInError } from './key-release-sign-in';

type Translate = (key: string, fallback: string, vars?: Record<string, string | number>) => string;

/** The sentence for a managed-key failure, or null when `err` is not one. */
export function releaseErrorText(err: unknown, t: Translate): string | null {
  if (err instanceof SignInError) {
    if (err.reason === 'denied') return t('encryption.release_denied', 'The sign-in was cancelled.');
    if (err.reason === 'cancelled') return t('encryption.release_cancelled', 'Cancelled.');
    return t('encryption.release_failed', 'RootiestID couldn\'t finish the sign-in. Try again.');
  }
  if (err instanceof KeyReleaseError) {
    switch (err.code) {
      case 'sign_in_refused': return t('encryption.release_refused', 'RootiestID didn\'t confirm it was you. Try again.');
      case 'sign_in_stale': return t('encryption.release_stale', 'The sign-in took too long to come back. Try again.');
      case 'other_member': return t('encryption.release_other_member', 'You signed in to RootiestID as someone else. Sign in with the account you use for mail.');
      case 'not_managed': return t('encryption.release_not_managed', 'Rootiest Solutions doesn\'t manage your key any more. Use your recovery phrase.');
      case 'not_available': return t('encryption.release_not_available', 'Rootiest Solutions can\'t manage keys right now. Try again later.');
      case 'unauthorized': return t('encryption.backup_server_signin', 'The key service did not accept your sign-in. Sign in again, then retry.');
      case 'rate_limited': return t('encryption.release_busy', 'Too many unlocks in the last day. Try again tomorrow.');
      default: return t('encryption.release_error', 'The key service could not do that right now ({code}). Try again later.', { code: err.code });
    }
  }
  return null;
}
