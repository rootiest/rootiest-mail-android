// "Set up encryption" or "Restore your key" on a new sign-in or device, like
// the invitation to turn on notifications (components/
// EncryptionOnboardingPrompt.tsx draws it, after that one): it offers the
// restore when the member's backup is on the Rootiest server, and the set up
// when there is none. Only where the key service is (the Rootiest server),
// never with a key of the member's own already here (OpenPGP or S/MIME),
// and never again for an account once either button is tapped. The webmail
// shows the same card (rootiest-encryption-plugin src/rootiest/encryption-notice.ts).

import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';

export type EncryptionPromptKind = 'setup' | 'restore';

const dismissedKey = (accountId: string) => `rootiest.encryptionPrompt.dismissed:${accountId}`;

export interface EncryptionPromptDeps {
  available(): Promise<boolean>;
  hasKey(): Promise<boolean>;
  serverBackup(): Promise<boolean>;
  dismissed(accountId: string): Promise<boolean>;
}

const defaults: EncryptionPromptDeps = {
  available: async () => (await import('../../api/key-backup-server')).serverBackupAvailable(),
  hasKey: async () => (await import('./keyring')).ownKeys().length > 0,
  async serverBackup() {
    const { fetchServerBackup } = await import('../../api/key-backup-server');
    return (await fetchServerBackup()) !== null;
  },
  async dismissed(accountId) {
    return (await AsyncStorage.getItem(dismissedKey(accountId))) !== null;
  },
};

/** Which card to show for the account now, if any. */
export async function encryptionPromptKind(accountId: string, deps: EncryptionPromptDeps = defaults): Promise<EncryptionPromptKind | null> {
  if (!(await deps.available()) || (await deps.hasKey())) return null;
  if (await deps.dismissed(accountId)) return null;
  return (await deps.serverBackup().catch(() => false)) ? 'restore' : 'setup';
}

/** Either button: the card doesn't come back for the account. */
export async function dismissEncryptionPrompt(accountId: string): Promise<void> {
  await AsyncStorage.setItem(dismissedKey(accountId), String(Date.now()));
}

/**
 * What Settings › Encryption starts when it opens from the card: the set up
 * sheet, or the restore of the server backup. Consumed once.
 */
interface PendingEncryptionAction {
  action: EncryptionPromptKind | null;
  set: (action: EncryptionPromptKind | null) => void;
  consume: () => EncryptionPromptKind | null;
}

export const usePendingEncryptionAction = create<PendingEncryptionAction>((set, get) => ({
  action: null,
  set: (action) => set({ action }),
  consume: () => {
    const action = get().action;
    if (action) set({ action: null });
    return action;
  },
}));

/**
 * One floating card at a time above the tab bar: the notifications card
 * says when it is up, and this one waits for it to go.
 */
export const useFloatingPromptSlot = create<{ pushShowing: boolean; setPushShowing: (on: boolean) => void }>((set) => ({
  pushShowing: false,
  setPushShowing: (on) => set({ pushShowing: on }),
}));
