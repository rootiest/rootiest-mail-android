// The unlock mode the settings ask for (Settings > Encryption > Unlock your
// keys), as this device can do it, and the keyring calls that go with it for
// the screens: the composer, the reader and the settings.

import { useSettingsStore } from '../../stores/settings-store';
import { useLocaleStore } from '../../stores/locale-store';
import type { CryptoKeyRecord } from '../../stores/crypto-keys-store';
import { canUseBiometricSecrets } from './secret-store';
import { rememberPassphrase, unlockWithSaved, type KeyUnlockMode } from './keyring';

/** The chosen mode; a fingerprint or face that this device can't check falls back to typing the passphrase. */
export function keyUnlockMode(): KeyUnlockMode {
  const mode = useSettingsStore.getState().keyUnlock;
  if (mode === 'biometric' && !canUseBiometricSecrets()) return 'passphrase';
  return mode;
}

export function biometricPrompt(): string {
  return useLocaleStore.getState().t('encryption.biometric_prompt', 'Unlock your encryption key');
}

/** Unlock without typing, the way the settings say (see keyring.unlockWithSaved). */
export function unlockWithoutTyping(record: CryptoKeyRecord, opts: { auto?: boolean } = {}): Promise<boolean> {
  return unlockWithSaved(record, keyUnlockMode(), { auto: opts.auto, prompt: biometricPrompt() }).catch(() => false);
}

/** After a passphrase was typed: keep it for next time when the settings say so. */
export function rememberTypedPassphrase(record: CryptoKeyRecord, passphrase: string): Promise<boolean> {
  const t = useLocaleStore.getState().t;
  return rememberPassphrase(record, passphrase, keyUnlockMode(), t('encryption.biometric_save_prompt', 'Keep your passphrase behind your fingerprint or face'));
}
