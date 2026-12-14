import React from 'react';
import Dialog from '../Dialog';
import { useLocaleStore } from '../../stores/locale-store';
import type { CryptoKeyRecord } from '../../stores/crypto-keys-store';
import { isManagedCertificate, isUnlocked, unlock } from '../../lib/crypto/keyring';
import { keyLabel } from '../../lib/crypto/key-labels';
import { biometricPrompt, keyUnlockMode, rememberTypedPassphrase } from '../../lib/crypto/unlock-mode';
import { unlockManagedKeys } from '../../lib/crypto/managed-key';
import { releaseErrorText } from '../../lib/crypto/release-error-text';

/**
 * Asks for the passphrase of a PGP key or the password of an S/MIME .p12
 * and unlocks it for this session (the plugins' unlock prompt). A wrong
 * passphrase keeps the dialog open with the reason. The passphrase is then
 * kept for the next sessions when Settings > Encryption says so.
 *
 * A managed key (rootiest-wks #21), or a managed Rootiest certificate, has
 * no phrase to type: the dialog offers a RootiestID sign-in instead, which
 * unlocks every one of the member's keys and keeps the phrase the same way.
 */
export function UnlockKeyDialog({
  record, reason, onUnlocked, onCancel,
}: {
  /** The key to unlock; null hides the dialog. */
  record: CryptoKeyRecord | null;
  /** Why it is needed ("to read this message", "to sign"). */
  reason?: string;
  onUnlocked: () => void;
  onCancel: () => void;
}) {
  const t = useLocaleStore((s) => s.t);
  const [value, setValue] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    setValue('');
    setError(null);
    setBusy(false);
  }, [record?.id]);

  if (!record) return null;
  const label = keyLabel(record);
  const mode = keyUnlockMode();
  // A managed Rootiest certificate's key opens with the managed phrase too.
  const managed = (record.kind === 'pgp' && !!record.managed) || isManagedCertificate(record);

  if (managed) {
    const signIn = async () => {
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        await unlockManagedKeys(mode, biometricPrompt());
        if (isUnlocked(record)) onUnlocked();
        else setError(t('encryption.release_wrong_phrase', 'The phrase from Rootiest Solutions doesn\'t open this key.'));
      } catch (err) {
        setError(releaseErrorText(err, t) ?? (err instanceof Error ? err.message : String(err)));
      } finally {
        setBusy(false);
      }
    };
    return (
      <Dialog
        visible
        title={t('encryption.unlock_title', 'Unlock key')}
        message={[
          t('encryption.unlock_managed_message', 'Rootiest Solutions manages your key. Sign in to RootiestID to unlock it.'),
          reason,
          mode === 'biometric'
            ? t('encryption.unlock_keeps_biometric', 'Your fingerprint or face unlocks it from then on.')
            : mode === 'device'
            ? t('encryption.unlock_keeps_device', 'It is kept on this device, and the key unlocks by itself from then on.')
            : null,
          error,
        ].filter(Boolean).join('\n\n')}
        confirmText={busy ? t('encryption.unlocking', 'Unlocking…') : t('encryption.sign_in', 'Sign in to RootiestID')}
        confirmDisabled={busy}
        onConfirm={() => void signIn()}
        onCancel={onCancel}
      />
    );
  }
  const message = [
    record.kind === 'pgp'
      ? t('encryption.unlock_pgp_message', 'Enter the passphrase of your PGP key {key}.', { key: label })
      : t('encryption.unlock_smime_message', 'Enter the password of your S/MIME certificate {key}.', { key: label }),
    reason,
    mode === 'biometric'
      ? t('encryption.unlock_keeps_biometric', 'Your fingerprint or face unlocks it from then on.')
      : mode === 'device'
      ? t('encryption.unlock_keeps_device', 'It is kept on this device, and the key unlocks by itself from then on.')
      : null,
    error,
  ].filter(Boolean).join('\n\n');

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await unlock(record, value);
      // Kept before going on, so a fingerprint prompt shows over this dialog.
      await rememberTypedPassphrase(record, value);
      setValue('');
      onUnlocked();
    } catch (err) {
      setError(err instanceof Error && /passphrase|password/i.test(err.message)
        ? t('encryption.wrong_passphrase', 'That passphrase is not right.')
        : err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      visible
      title={t('encryption.unlock_title', 'Unlock key')}
      message={message}
      confirmText={busy ? t('encryption.unlocking', 'Unlocking…') : t('encryption.unlock', 'Unlock')}
      confirmDisabled={busy || (record.kind === 'smime' ? false : value.length === 0)}
      input={{
        value,
        onChangeText: setValue,
        placeholder: record.kind === 'pgp' ? t('encryption.passphrase', 'Passphrase') : t('encryption.password', 'Password'),
        props: { secureTextEntry: true, autoCapitalize: 'none', autoCorrect: false, textContentType: 'password' },
      }}
      onConfirm={() => void submit()}
      onCancel={() => {
        setValue('');
        onCancel();
      }}
    />
  );
}
