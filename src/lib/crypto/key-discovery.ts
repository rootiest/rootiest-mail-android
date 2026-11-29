// Finding recipients' PGP keys on their own when encrypting: the composer asks
// for the addresses that have no key yet, and each is looked up in its
// domain's Web Key Directory (wkd.ts). A key found is saved like any other
// (source 'wkd'), so it's used from then on and shows under Settings ->
// Encryption. Keys found this way are looked up again after a week, so a key
// the owner replaces is picked up; an address with none isn't asked again
// for an hour.

import { useCryptoKeysStore, keysForEmail, isRecordCurrent, type PgpKeyRecord } from '../../stores/crypto-keys-store';
import { deleteKey, importPgpKey } from './keyring';
import { lookupWkd, type WkdOptions } from './wkd';

export const WKD_REFRESH_MS = 7 * 24 * 60 * 60 * 1000;
export const WKD_MISS_MS = 60 * 60 * 1000;

const misses = new Map<string, number>();
const inflight = new Map<string, Promise<boolean>>();

function pgpKeysFor(email: string): PgpKeyRecord[] {
  return keysForEmail(useCryptoKeysStore.getState().keys, email)
    .filter((k): k is PgpKeyRecord => k.kind === 'pgp' && isRecordCurrent(k));
}

/** Should `email` be looked up now? Not when a key came from elsewhere, a WKD key is recent, or it was missed lately. */
export function needsWkdLookup(email: string, now = Date.now()): boolean {
  const address = email.trim().toLowerCase();
  if (!address.includes('@')) return false;
  const keys = pgpKeysFor(address);
  if (keys.some((k) => k.source !== 'wkd')) return false;
  if (keys.length && keys.every((k) => now - Date.parse(k.addedAt) < WKD_REFRESH_MS)) return false;
  const missedUntil = misses.get(address);
  return !(missedUntil && missedUntil > now);
}

async function discoverOne(address: string, opts: WkdOptions): Promise<boolean> {
  const found = await lookupWkd(address, opts);
  if (!found.length) {
    // A key found earlier stays: the domain may only be unreachable for now.
    misses.set(address, Date.now() + WKD_MISS_MS);
    return pgpKeysFor(address).length > 0;
  }
  misses.delete(address);
  const ids = new Set<string>();
  for (const armored of found) {
    try {
      ids.add((await importPgpKey(armored, undefined, 'wkd')).id);
    } catch {
      // a key openpgp can't take is skipped
    }
  }
  // A key the domain no longer publishes for the address is dropped (only ones that came from WKD).
  for (const old of pgpKeysFor(address)) {
    if (old.source === 'wkd' && !old.hasPrivate && !ids.has(old.id)) await deleteKey(old);
  }
  return ids.size > 0;
}

/**
 * Look up the PGP keys of those `emails` that need it (needsWkdLookup), all at
 * once; resolves to the addresses that have a key afterwards. Never throws:
 * a lookup that fails counts as no key.
 */
export async function discoverPgpKeys(emails: string[], opts: WkdOptions = {}): Promise<string[]> {
  const addresses = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))].filter((e) => needsWkdLookup(e));
  const results = await Promise.all(addresses.map(async (address) => {
    let p = inflight.get(address);
    if (!p) {
      p = discoverOne(address, opts).catch(() => false).finally(() => inflight.delete(address));
      inflight.set(address, p);
    }
    return (await p) ? address : null;
  }));
  return results.filter((a): a is string => !!a);
}

/** Forget remembered misses (tests, and a manual search that should try again). */
export function clearWkdMisses(): void {
  misses.clear();
}
