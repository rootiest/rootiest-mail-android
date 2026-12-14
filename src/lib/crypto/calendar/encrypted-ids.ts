// Which events of the calendar came from the server encrypted, and how
// (lib/crypto/calendar/calendar-encryption.ts): kept apart from it, without
// its imports, so the calendar store can ask on every save of its cache.
//
// 'full': with the placeholders (title "Encrypted", the month's first day).
// 'clear': its title and times kept readable for its reminders.

import { useAccountStore } from '../../../stores/account-store';

export type EncryptedMode = 'full' | 'clear';

const encryptedIds = new Map<string, EncryptedMode>();
const idKey = (id: string) => `${useAccountStore.getState().activeAccountId ?? ''}|${id}`;

/** How the event with this store id came from the server, when it came encrypted. */
export function encryptedMode(id: string): EncryptedMode | undefined {
  return encryptedIds.get(idKey(id));
}

export function markEncrypted(id: string, mode: EncryptedMode): void {
  encryptedIds.set(idKey(id), mode);
}

/** Was this event decrypted on this device? It is then never kept in the calendar's cache on the device. */
export function isDecryptedEvent(event: { id: string; accountId?: string }): boolean {
  return !event.accountId && encryptedIds.has(idKey(event.id));
}

export function forgetEncryptedIds(): void {
  encryptedIds.clear();
}

const changeListeners = new Set<() => void>();

/**
 * Called when what opens has changed: a key was unlocked while encrypted
 * events were left out, or every key was locked while some were open. The
 * calendar loads its events again.
 */
export function onEncryptedEventsChanged(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

export function encryptedEventsChanged(): void {
  for (const l of changeListeners) l();
}
