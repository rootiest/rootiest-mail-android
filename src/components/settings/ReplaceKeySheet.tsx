import React from 'react';
import { View, Text, StyleSheet, Modal, Pressable, ScrollView, ActivityIndicator, TextInput } from 'react-native';
import Button from '../Button';
import { spacing, radius, typography, type ThemePalette } from '../../theme/tokens';
import { useColors } from '../../theme/colors';
import { useLocaleStore } from '../../stores/locale-store';
import { MODAL_ORIENTATIONS } from '../../lib/modal-orientations';
import { useSheetBottomInset } from '../../lib/sheet-bottom-inset';
import { newRecoveryPhrase, phraseWords } from '../../lib/crypto/recovery-phrase';
import { publishMemberKey, shareBackup, type PublishResult } from '../../lib/crypto/encryption-setup';
import { checkRecoveryPhrase, memberBackup, replaceMemberKey } from '../../lib/crypto/keyring';
import { KeyBackupPhraseError } from '../../lib/crypto/key-backup';
import { biometricPrompt, keyUnlockMode } from '../../lib/crypto/unlock-mode';
import { fetchServerBackup, serverBackupAvailable, storeServerBackup } from '../../api/key-backup-server';
import { keepStoredMailKeyCurrent } from '../../lib/crypto/stored-mail';
import { NewPhrasePanel } from './NewPhrasePanel';
import { releaseManagedPhrase } from '../../lib/crypto/managed-key';
import { releaseErrorText } from '../../lib/crypto/release-error-text';

type Step = 'current' | 'phrase' | 'working' | 'done';

interface Outcome {
  published: PublishResult[];
  backup: 'updated' | 'failed' | 'none';
  backupError?: string;
  /** Stored mail encrypted with the old key now is with the new one, or couldn't be switched. */
  storedMail: 'updated' | 'failed' | 'unchanged';
  storedMailError?: string;
}

/**
 * Revoke and replace the member's key (rootiest/rootiest-wks#10), as the
 * webmail does it: the current recovery phrase is asked and checked, a new
 * phrase is shown and must be marked saved, then the old key is revoked, a
 * new one made, every key moved to the new phrase (keyring.replaceMemberKey),
 * the new key alone published, the server copy of the backup updated if
 * there is one, stored mail encrypted with the new key if it was with the
 * old one (lib/crypto/stored-mail.ts), and a new backup offered as a file.
 *
 * A managed key (rootiest/rootiest-wks#21) is replaced after one RootiestID
 * sign-in instead of the two phrase steps: the new key is protected with the
 * same managed phrase, and no file is offered (only that phrase opens it).
 */
export function ReplaceKeySheet({ visible, managed = false, onClose, errorText, onServerBackup }: {
  visible: boolean;
  managed?: boolean;
  onClose: () => void;
  errorText: (err: unknown) => string;
  onServerBackup: (updated: string) => void;
}) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const bottomInset = useSheetBottomInset(visible);

  const [step, setStep] = React.useState<Step>('current');
  const [oldPhrase, setOldPhrase] = React.useState('');
  const [newPhrase, setNewPhrase] = React.useState('');
  const [saved, setSaved] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [outcome, setOutcome] = React.useState<Outcome | null>(null);

  React.useEffect(() => {
    if (!visible) return;
    setStep('current');
    setOldPhrase('');
    setNewPhrase('');
    setSaved(false);
    setBusy(false);
    setError(null);
    setOutcome(null);
  }, [visible]);

  const describe = (err: unknown) => err instanceof KeyBackupPhraseError
    ? t('encryption.replace_wrong_phrase', 'That is not your current recovery phrase. Check each word.')
    : releaseErrorText(err, t) ?? errorText(err);

  const replaceManaged = async () => {
    setBusy(true);
    setError(null);
    let phrase: string;
    try {
      phrase = (await releaseManagedPhrase()).phrase;
    } catch (err) {
      setError(describe(err));
      return;
    } finally {
      setBusy(false);
    }
    await replace(phrase, phrase);
  };

  const checkOld = async () => {
    setBusy(true);
    setError(null);
    try {
      await checkRecoveryPhrase(oldPhrase);
      setNewPhrase(newRecoveryPhrase());
      setSaved(false);
      setStep('phrase');
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  };

  const replace = async (from = oldPhrase, to = newPhrase) => {
    setStep('working');
    setError(null);
    try {
      const { current } = await replaceMemberKey({ oldPhrase: from, newPhrase: to, managed, mode: keyUnlockMode(), prompt: biometricPrompt() });
      setOldPhrase('');
      setNewPhrase('');
      // Only the new key is published; the revoked one stays on this device.
      const { getIdentities } = await import('../../api/identity');
      const published = await publishMemberKey(current, await getIdentities()).catch(() => []);
      let backup: Outcome['backup'] = 'none';
      let backupError: string | undefined;
      if (serverBackupAvailable()) {
        try {
          if (await fetchServerBackup()) {
            const stored = await storeServerBackup(await memberBackup());
            onServerBackup(stored.updated);
            backup = 'updated';
          }
        } catch (err) {
          backup = 'failed';
          backupError = errorText(err);
        }
      }
      // The calendar key is encrypted to the new key, while the old one still opens it.
      const { keepCalendarKeyCurrentNow } = await import('../../lib/crypto/calendar/calendar-encryption');
      await keepCalendarKeyCurrentNow();
      let storedMail: Outcome['storedMail'] = 'unchanged';
      let storedMailError: string | undefined;
      try {
        storedMail = await keepStoredMailKeyCurrent(current);
      } catch (err) {
        storedMail = 'failed';
        storedMailError = err instanceof Error ? err.message : String(err);
      }
      setOutcome({ published, backup, backupError, storedMail, storedMailError });
      setStep('done');
    } catch (err) {
      setError(describe(err));
      setStep(managed ? 'current' : 'phrase');
    }
  };

  const download = async () => {
    setBusy(true);
    try {
      await shareBackup(await memberBackup(), t('encryption.backup_download', 'Download backup'));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  // Nothing changes before Replace; while it runs, wait.
  const close = () => { if (step !== 'working' && !busy) onClose(); };

  let body: React.ReactNode;
  let footer: React.ReactNode;
  if (step === 'current' && managed) {
    body = (
      <>
        <Text style={styles.text}>{t('encryption.replace_message', 'Do this if your key may have been seen by someone else. A new key is made and published, and the old one is revoked: it stays here to read old mail, but nobody can encrypt to it any more. Other mail apps need your new backup.')}</Text>
        <Text style={styles.note}>{t('encryption.replace_new_phrase_managed', 'Sign in to RootiestID first. Rootiest Solutions manages your new key too.')}</Text>
      </>
    );
    footer = (
      <>
        <Button size="sm" variant="outline" disabled={busy} onPress={onClose}>{t('common.cancel', 'Cancel')}</Button>
        <Button size="sm" variant="destructive" loading={busy} disabled={busy} onPress={() => void replaceManaged()}>{t('encryption.sign_in', 'Sign in to RootiestID')}</Button>
      </>
    );
  } else if (step === 'current') {
    body = (
      <>
        <Text style={styles.text}>{t('encryption.replace_message', 'Do this if your key may have been seen by someone else. A new key is made and published, and the old one is revoked: it stays here to read old mail, but nobody can encrypt to it any more. Other mail apps need your new backup.')}</Text>
        <Text style={styles.note}>{t('encryption.replace_new_phrase', 'You also get a new recovery phrase. Enter your current one first.')}</Text>
        <Text style={styles.text}>{t('encryption.backup_phrase_message', 'Enter the twelve words of your recovery phrase. Spaces, commas or numbers between them are fine.')}</Text>
        <TextInput
          value={oldPhrase}
          onChangeText={setOldPhrase}
          placeholder={t('encryption.backup_phrase', 'Recovery phrase')}
          placeholderTextColor={c.textMuted}
          autoCapitalize="none"
          autoCorrect={false}
          multiline
          editable={!busy}
          style={styles.input}
          accessibilityLabel={t('encryption.backup_phrase', 'Recovery phrase')}
        />
      </>
    );
    footer = (
      <>
        <Button size="sm" variant="outline" disabled={busy} onPress={onClose}>{t('common.cancel', 'Cancel')}</Button>
        <Button size="sm" loading={busy} disabled={busy || phraseWords(oldPhrase).length === 0} onPress={() => void checkOld()}>{t('encryption.setup_next', 'Next')}</Button>
      </>
    );
  } else if (step === 'phrase') {
    body = (
      <NewPhrasePanel
        phrase={newPhrase}
        text={t('encryption.replace_phrase_text', 'This is your new recovery phrase. From now on it opens all your keys and your backup, and the old one no longer does. Write it down, or save it in a password manager. Keep it private.')}
        saved={saved}
        onSaved={setSaved}
        onError={setError}
      />
    );
    footer = (
      <>
        <Button size="sm" variant="outline" onPress={onClose}>{t('common.cancel', 'Cancel')}</Button>
        <Button size="sm" variant="destructive" disabled={!saved} onPress={() => void replace(oldPhrase, newPhrase)}>{t('encryption.replace_confirm', 'Replace')}</Button>
      </>
    );
  } else if (step === 'working') {
    body = (
      <View style={styles.center}>
        <ActivityIndicator color={c.primary} />
        <Text style={styles.text}>{t('encryption.replace_working', 'Replacing your key…')}</Text>
      </View>
    );
    footer = null;
  } else {
    const anySent = !!outcome?.published.some((p) => p.sent);
    body = (
      <>
        {outcome?.published.map((p) => (
          <Text key={p.email} style={[styles.note, { color: p.sent ? c.success : c.error }]}>
            {p.sent
              ? t('encryption.setup_publish_sent', '{email}: sent. You get a reply by mail when it is published, usually within a few minutes.', { email: p.email })
              : t('encryption.setup_publish_failed', '{email}: not sent ({error}). You can publish it later in Settings › Encryption.', { email: p.email, error: p.error ?? '' })}
          </Text>
        ))}
        <Text style={styles.text}>
          {anySent
            ? t('encryption.replace_done_published', 'The new key is sent for publishing; you get a reply by mail.')
            : t('encryption.replace_done_unpublished', 'Publish the new key from its row below.')}
        </Text>
        {outcome?.backup === 'updated' && <Text style={[styles.note, { color: c.success }]}>{t('encryption.replace_backup_updated', 'Your backup on the server is updated.')}</Text>}
        {outcome?.backup === 'failed' && (
          <Text style={[styles.note, { color: c.error }]}>{t('encryption.backup_server_failed', 'Your backup could not be saved on the server: {error}', { error: outcome.backupError ?? '' })}</Text>
        )}
        {outcome?.storedMail === 'updated' && (
          <Text style={[styles.note, { color: c.success }]}>{t('encryption.stored_replace_updated', 'Your stored mail is encrypted with the new key from now on.')}</Text>
        )}
        {outcome?.storedMail === 'failed' && (
          <Text style={[styles.note, { color: c.error }]}>{t('encryption.stored_replace_failed', 'The server still encrypts your stored mail with the old key ({error}). Update it under Stored mail.', { error: outcome.storedMailError ?? '' })}</Text>
        )}
        {managed ? (
          <Text style={styles.text}>{t('encryption.replace_done_backup_managed', 'Your other devices get the new key when you sign in to RootiestID there.')}</Text>
        ) : (
          <>
            <Text style={styles.text}>{t('encryption.replace_done_backup', 'Download a new backup and import it in your other mail apps: the old one does not have the new key.')}</Text>
            <View style={styles.buttons}>
              <Button size="sm" variant="outline" loading={busy} disabled={busy} onPress={() => void download()}>{t('encryption.backup_download', 'Download backup')}</Button>
            </View>
          </>
        )}
      </>
    );
    footer = <Button size="sm" disabled={busy} onPress={onClose}>{t('encryption.setup_finish', 'Done')}</Button>;
  }

  return (
    <Modal supportedOrientations={MODAL_ORIENTATIONS} visible={visible} transparent animationType="fade" onRequestClose={close}>
      <View style={[styles.backdrop, { paddingBottom: spacing.lg + bottomInset }]}>
        {/* Behind the card, not around it: a Pressable around the ScrollView takes swipes on its text, so it would not scroll on Android */}
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={close} />
        <View style={styles.card}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
            <Text style={styles.title} accessibilityRole="header">
              {step === 'done' ? t('encryption.replace_done_title', 'Your key is replaced') : t('encryption.replace_title', 'Replace your key?')}
            </Text>
            {body}
            {error && <Text style={[styles.note, { color: c.error }]}>{error}</Text>}
          </ScrollView>
          {footer && <View style={styles.footer}>{footer}</View>}
        </View>
      </View>
    </Modal>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center', padding: spacing.lg },
    card: {
      width: '100%', maxWidth: 480, maxHeight: '90%', backgroundColor: c.background, borderRadius: radius.md,
      borderWidth: 1, borderColor: c.border, padding: spacing.lg,
    },
    content: { gap: spacing.md },
    title: { ...typography.h3, color: c.text },
    text: { ...typography.body, color: c.text },
    note: { ...typography.caption, color: c.textMuted },
    input: {
      ...typography.body, color: c.text, minHeight: 72, textAlignVertical: 'top',
      borderWidth: 1, borderColor: c.border, borderRadius: radius.sm, padding: spacing.sm,
    },
    buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    center: { alignItems: 'center', gap: spacing.md, paddingVertical: spacing.lg },
    footer: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm, marginTop: spacing.md },
  });
}
