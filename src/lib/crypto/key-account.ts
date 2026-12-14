// Which account a member's own key belongs to.
//
// The key list is per device (stores/crypto-keys-store.ts): a contact's public
// key is the same whichever account you write from. A member's own recovery
// key is not: its recovery phrase, its server backup and its managed mode
// (rootiest-wks docs/key-backup.md) belong to one account. So a recovery key
// records the account it was set up or restored for, and only that account
// sees it, unlocks it, backs it up or changes it. Signing out keeps it on the
// device, hidden, and signing in to the account again shows it again, still
// locked as before. Keys imported by hand and contacts' keys stay shared.

import React from 'react';
import { useAccountStore, type AccountEntry } from '../../stores/account-store';
import { useCryptoKeysStore, type CryptoKeyRecord, type PgpKeyRecord } from '../../stores/crypto-keys-store';

/** The id of the account keys are set up, restored and used for now, or null when none is active. */
export function currentKeyAccount(): string | null {
  return useAccountStore.getState().activeAccountId;
}

const isRecovery = (record: CryptoKeyRecord): record is PgpKeyRecord => record.kind === 'pgp' && !!record.recovery;

/**
 * Does `account` see this record? A recovery key only for its own account,
 * and so a Rootiest certificate (it was issued for that account's
 * addresses); every other key for all.
 */
export function visibleTo(record: CryptoKeyRecord, account: string | null): boolean {
  if (record.kind === 'smime' && record.rootiest) return !record.account || record.account === account;
  if (!isRecovery(record)) return true;
  return (record.account ?? null) === account;
}

/** The records the active account sees. */
export function visibleKeys(keys: CryptoKeyRecord[] = useCryptoKeysStore.getState().keys, account = currentKeyAccount()): CryptoKeyRecord[] {
  return keys.filter((k) => visibleTo(k, account));
}

/** The key list as the active account sees it, for screens. */
export function useVisibleCryptoKeys(): CryptoKeyRecord[] {
  const keys = useCryptoKeysStore((s) => s.keys);
  const account = useAccountStore((s) => s.activeAccountId);
  return React.useMemo(() => visibleKeys(keys, account), [keys, account]);
}

/** The addresses an account is known by. */
function accountAddresses(account: AccountEntry): string[] {
  return [account.email, account.username].filter((a) => a && a.includes('@')).map((a) => a.trim().toLowerCase());
}

/**
 * The account an untagged recovery key belongs to (one from before keys
 * were tied to accounts): the one account whose address is on the key. Null
 * when no signed-in account or more than one matches; the key then stays
 * hidden rather than shown to the wrong account, and is claimed when its
 * account signs in. Never "the only account": after signing out of the
 * owner, that would hand its key to whoever signed in next.
 */
export function ownerOf(record: PgpKeyRecord, accounts: AccountEntry[]): string | null {
  const emails = new Set(record.emails.map((e) => e.toLowerCase()));
  const matching = accounts.filter((a) => accountAddresses(a).some((e) => emails.has(e)));
  return matching.length === 1 ? matching[0].id : null;
}

/** Tag the untagged recovery keys with their account, where it is clear. Returns how many were tagged. */
export function claimUntaggedKeys(): number {
  const accounts = useAccountStore.getState().accounts;
  if (!accounts.length) return 0;
  let tagged = 0;
  const keys = useCryptoKeysStore.getState().keys.map((k) => {
    if (!isRecovery(k) || k.account) return k;
    const owner = ownerOf(k, accounts);
    if (!owner) return k;
    tagged++;
    return { ...k, account: owner };
  });
  if (tagged) useCryptoKeysStore.setState({ keys });
  return tagged;
}

/** Tag untagged keys now and whenever the keys or the accounts change. Returns a stop function. */
export function startKeyAccountClaims(): () => void {
  claimUntaggedKeys();
  const stopKeys = useCryptoKeysStore.subscribe(() => { claimUntaggedKeys(); });
  const stopAccounts = useAccountStore.subscribe(() => { claimUntaggedKeys(); });
  return () => { stopKeys(); stopAccounts(); };
}
