// "Set up encryption" or "Restore your key" on a new sign-in or device
// (lib/crypto/encryption-prompt.ts), and the three ways to keep a key in
// Set up encryption (lib/crypto/key-choice.ts), in the order they are suggested.
import { beforeEach, describe, expect, it } from 'vitest';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  dismissEncryptionPrompt, encryptionPromptKind, useFloatingPromptSlot, usePendingEncryptionAction, type EncryptionPromptDeps,
} from '../encryption-prompt';
import { choiceText, keyChoices } from '../key-choice';

const t = (_key: string, fallback: string) => fallback;

const deps = (over: Partial<EncryptionPromptDeps> = {}): EncryptionPromptDeps => ({
  available: async () => true,
  hasKey: async () => false,
  serverBackup: async () => false,
  dismissed: async () => false,
  ...over,
});

beforeEach(async () => {
  await AsyncStorage.clear();
  usePendingEncryptionAction.setState({ action: null });
});

describe('the card', () => {
  it('offers the restore with a backup on the server, else the set up', async () => {
    expect(await encryptionPromptKind('acct', deps())).toBe('setup');
    expect(await encryptionPromptKind('acct', deps({ serverBackup: async () => true }))).toBe('restore');
    expect(await encryptionPromptKind('acct', deps({ serverBackup: async () => { throw new Error('offline'); } }))).toBe('setup');
  });

  it('isn\'t shown with a key here, without the key service, or once put off', async () => {
    expect(await encryptionPromptKind('acct', deps({ hasKey: async () => true }))).toBeNull();
    expect(await encryptionPromptKind('acct', deps({ available: async () => false }))).toBeNull();
    expect(await encryptionPromptKind('acct', deps({ dismissed: async () => true }))).toBeNull();
  });

  it('is put off for the account alone', async () => {
    await dismissEncryptionPrompt('acct');
    const stored = (id: string) => encryptionPromptKind(id, deps({ dismissed: async (a) => (await AsyncStorage.getItem(`rootiest.encryptionPrompt.dismissed:${a}`)) !== null }));
    expect(await stored('acct')).toBeNull();
    expect(await stored('other')).toBe('setup');
  });

  it('hands Settings › Encryption what to start, once', () => {
    usePendingEncryptionAction.getState().set('restore');
    expect(usePendingEncryptionAction.getState().consume()).toBe('restore');
    expect(usePendingEncryptionAction.getState().consume()).toBeNull();
  });

  it('knows when the notifications card is up', () => {
    useFloatingPromptSlot.getState().setPushShowing(true);
    expect(useFloatingPromptSlot.getState().pushShowing).toBe(true);
    useFloatingPromptSlot.getState().setPushShowing(false);
  });
});

describe('how the key is kept', () => {
  it('lists the server, managed and import, in that order', () => {
    expect(keyChoices({ serverBackups: true, managedOffered: true, canImport: true })).toEqual(['server', 'managed', 'import']);
    expect(keyChoices({ serverBackups: true, managedOffered: false, canImport: true })).toEqual(['server', 'import']);
    expect(keyChoices({ serverBackups: false, managedOffered: false, canImport: false })).toEqual(['self']);
  });

  it('says what each is good for and what to keep in mind, with the webmail\'s warnings', () => {
    for (const choice of ['server', 'self', 'managed', 'import'] as const) {
      const text = choiceText(choice, t);
      for (const part of [text.label, text.about, text.pro, text.con]) expect(part.length).toBeGreaterThan(10);
    }
    expect(choiceText('server', t).label).toBe('Keep your key on the Rootiest server, locked with your recovery phrase');
    expect(choiceText('server', t).pro).toMatch(/^Only you can read your encrypted mail, not even Rootiest Solutions\./);
    expect(choiceText('managed', t).con).toMatch(/^Rootiest Solutions could read your encrypted mail, and so could anyone who took over our server\./);
    expect(choiceText('import', t).label).toBe('Use a key you already have');
  });
});
