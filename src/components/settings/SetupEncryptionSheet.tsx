import React from 'react';
import { View, Text, StyleSheet, Modal, Pressable, ScrollView, ActivityIndicator } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import Button from '../Button';
import { ToggleSwitch } from './settings-section';
import { spacing, radius, typography, type ThemePalette } from '../../theme/tokens';
import { useColors } from '../../theme/colors';
import { useLocaleStore } from '../../stores/locale-store';
import { useSettingsStore } from '../../stores/settings-store';
import { useAccountStore } from '../../stores/account-store';
import { toast } from '../../stores/toast-store';
import { MODAL_ORIENTATIONS } from '../../lib/modal-orientations';
import { useSheetBottomInset } from '../../lib/sheet-bottom-inset';
import { newRecoveryPhrase, phraseWords } from '../../lib/crypto/recovery-phrase';
import { setupAddresses, shareBackup, shareTextFile } from '../../lib/crypto/encryption-setup';
import { memberBackup, setUpMemberKey } from '../../lib/crypto/keyring';
import { biometricPrompt, keyUnlockMode } from '../../lib/crypto/unlock-mode';
import { serverBackupAvailable, storeServerBackup } from '../../api/key-backup-server';
import { UnderstandDialog } from './UnderstandDialog';

type Step = 'intro' | 'addresses' | 'phrase' | 'creating' | 'backup';

/**
 * Set up encryption (rootiest/rootiest-wks#8): make the member's own key on
 * this device in a few plain steps. The recovery phrase is shown and saved
 * before the key is made, so leaving halfway leaves nothing behind; then the
 * key is made, protected with the phrase, and the backup kept on the server
 * (unless the member types "I understand" to go without) and offered as a file.
 * Publishing and the automatic-encryption step follow in the next phase.
 */
export function SetupEncryptionSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const bottomInset = useSheetBottomInset(visible);
  const preferredIdentityIds = useSettingsStore((s) => s.preferredIdentityIds);

  const [step, setStep] = React.useState<Step>('intro');
  const [name, setName] = React.useState('');
  const [emails, setEmails] = React.useState<string[] | null>(null);
  const [chosen, setChosen] = React.useState<Record<string, boolean>>({});
  const [phrase, setPhrase] = React.useState('');
  const [saved, setSaved] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [onServer, setOnServer] = React.useState(true);
  const [confirmOff, setConfirmOff] = React.useState(false);
  const [uploadFailed, setUploadFailed] = React.useState(false);
  const serverAvailable = React.useMemo(() => visible && serverBackupAvailable(), [visible]);

  React.useEffect(() => {
    if (!visible) return;
    setStep('intro');
    setEmails(null);
    setChosen({});
    setPhrase('');
    setSaved(false);
    setError(null);
    setOnServer(true);
    setUploadFailed(false);
    let live = true;
    void (async () => {
      try {
        const [{ getIdentities }, { jmapClient }] = await Promise.all([import('../../api/identity'), import('../../api/jmap-client')]);
        const ids = await getIdentities();
        const login = useAccountStore.getState().getActiveAccount()?.email || jmapClient.username;
        const accountId = jmapClient.connectedAccountId;
        const found = setupAddresses(ids, login, accountId ? preferredIdentityIds[accountId] : undefined);
        if (!live) return;
        setName(found.name);
        setEmails(found.emails);
        setChosen(Object.fromEntries(found.emails.map((e) => [e, true])));
      } catch (err) {
        if (live) { setEmails([]); setError(err instanceof Error ? err.message : String(err)); }
      }
    })();
    return () => { live = false; };
  }, [visible, preferredIdentityIds]);

  const picked = (emails ?? []).filter((e) => chosen[e]);
  const words = phraseWords(phrase);

  const toPhrase = () => {
    setPhrase(newRecoveryPhrase());
    setSaved(false);
    setStep('phrase');
  };

  const create = async () => {
    setStep('creating');
    setError(null);
    try {
      await setUpMemberKey({ name, emails: picked, phrase, mode: keyUnlockMode(), prompt: biometricPrompt() });
      setStep('backup');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStep('phrase');
    }
  };

  const copyPhrase = async () => {
    await Clipboard.setStringAsync(phrase);
    toast.info(t('encryption.setup_phrase_copied', 'Copied. Paste it somewhere safe, then copy something else so it doesn\'t stay on the clipboard.'));
  };

  const savePhraseFile = async () => {
    try {
      await shareTextFile('rootiest-recovery-phrase.txt', `${t('encryption.setup_phrase_file_header', 'Rootiest Mail recovery phrase')}\n\n${phrase}\n`, 'text/plain', t('encryption.setup_phrase_save', 'Save as a file'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const downloadBackup = async () => {
    setBusy(true);
    try {
      await shareBackup(await memberBackup(), t('encryption.backup_download', 'Download backup'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    if (serverAvailable && onServer) {
      setBusy(true);
      setError(null);
      try {
        await storeServerBackup(await memberBackup());
      } catch (err) {
        setUploadFailed(true);
        setError(t('encryption.backup_server_failed', 'Your backup could not be saved on the server: {error}', { error: err instanceof Error ? err.message : String(err) }));
        return;
      } finally {
        setBusy(false);
      }
    }
    toast.success(t('encryption.setup_done_toast', 'Encryption is set up'));
    onClose();
  };

  // Closing mid-way before the key exists leaves nothing behind; while it is being made, wait.
  const close = () => { if (step !== 'creating') onClose(); };

  let body: React.ReactNode;
  let footer: React.ReactNode;
  if (step === 'intro') {
    body = (
      <>
        <Text style={styles.text}>{t('encryption.setup_intro_1', 'Encryption keeps your mail private. When someone writes to you with encryption, only you can read the message: not us, and not anyone it passes through on the way.')}</Text>
        <Text style={styles.text}>{t('encryption.setup_intro_2', 'This makes your own key on this device. It works with people whose mail app supports encryption; mail to and from everyone else stays as it is today.')}</Text>
        <Text style={styles.text}>{t('encryption.setup_intro_3', 'You\'ll get a recovery phrase of twelve words. It\'s the only way to get your key back if you lose this device, so you\'ll need somewhere safe to keep it.')}</Text>
      </>
    );
    footer = (
      <>
        <Button size="sm" variant="outline" onPress={onClose}>{t('common.cancel', 'Cancel')}</Button>
        <Button size="sm" disabled={!emails || emails.length === 0} onPress={() => setStep('addresses')}>{t('encryption.setup_start', 'Start')}</Button>
      </>
    );
  } else if (step === 'addresses') {
    body = (
      <>
        <Text style={styles.text}>{t('encryption.setup_addresses_text', 'Your key works for the addresses you pick. Most people keep them all.')}</Text>
        {(emails ?? []).map((email) => (
          <View key={email} style={styles.row}>
            <Text style={styles.rowLabel} numberOfLines={1}>{email}</Text>
            <ToggleSwitch checked={!!chosen[email]} onChange={(v) => setChosen((s) => ({ ...s, [email]: v }))} accessibilityLabel={email} />
          </View>
        ))}
      </>
    );
    footer = (
      <>
        <Button size="sm" variant="outline" onPress={() => setStep('intro')}>{t('encryption.setup_back', 'Back')}</Button>
        <Button size="sm" disabled={picked.length === 0} onPress={toPhrase}>{t('encryption.setup_next', 'Next')}</Button>
      </>
    );
  } else if (step === 'phrase') {
    body = (
      <>
        <Text style={styles.text}>{t('encryption.setup_phrase_text', 'This is your recovery phrase. Write it down, or save it in a password manager. Anyone who has it and your backup can read your encrypted mail, so keep it private.')}</Text>
        <View style={styles.words} accessibilityLabel={phrase}>
          {words.map((word, i) => (
            <Text key={`${i}-${word}`} style={styles.word} selectable>{`${i + 1}. ${word}`}</Text>
          ))}
        </View>
        <View style={styles.buttons}>
          <Button size="sm" variant="outline" onPress={() => void copyPhrase()}>{t('encryption.setup_phrase_copy', 'Copy')}</Button>
          <Button size="sm" variant="outline" onPress={() => void savePhraseFile()}>{t('encryption.setup_phrase_save', 'Save as a file')}</Button>
        </View>
        <View style={styles.row}>
          <Text style={styles.rowLabel}>{t('encryption.setup_phrase_saved', 'I\'ve saved my recovery phrase')}</Text>
          <ToggleSwitch checked={saved} onChange={setSaved} accessibilityLabel={t('encryption.setup_phrase_saved', 'I\'ve saved my recovery phrase')} />
        </View>
        <Text style={styles.note}>{t('encryption.setup_phrase_note', 'We can\'t show it again after this, and we can\'t recover it for you.')}</Text>
      </>
    );
    footer = (
      <>
        <Button size="sm" variant="outline" onPress={() => setStep('addresses')}>{t('encryption.setup_back', 'Back')}</Button>
        <Button size="sm" disabled={!saved} onPress={() => void create()}>{t('encryption.setup_create', 'Make my key')}</Button>
      </>
    );
  } else if (step === 'creating') {
    body = (
      <View style={styles.center}>
        <ActivityIndicator color={c.primary} />
        <Text style={styles.text}>{t('encryption.setup_creating', 'Making your key…')}</Text>
      </View>
    );
    footer = null;
  } else {
    body = (
      <>
        <Text style={styles.text}>{t('encryption.setup_backup_text', 'Your key is ready. Save a backup of it too: the file opens with your recovery phrase, on a new device or in another mail app.')}</Text>
        {serverAvailable && (
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.rowLabel}>{t('encryption.backup_server_toggle', 'Keep a backup on the Rootiest server')}</Text>
              <Text style={styles.note}>{t('encryption.backup_server_note', 'Locked with your recovery phrase, which never leaves this device. Lets you restore your key on a new device without the file.')}</Text>
            </View>
            <ToggleSwitch
              checked={onServer}
              onChange={(v) => { if (v) setOnServer(true); else setConfirmOff(true); }}
              accessibilityLabel={t('encryption.backup_server_toggle', 'Keep a backup on the Rootiest server')}
            />
          </View>
        )}
        <View style={styles.buttons}>
          <Button size="sm" variant="outline" loading={busy} disabled={busy} onPress={() => void downloadBackup()}>{t('encryption.backup_download', 'Download backup')}</Button>
        </View>
        <Text style={styles.note}>{t('encryption.setup_backup_later', 'You can download it again any time in Settings › Encryption.')}</Text>
      </>
    );
    footer = uploadFailed ? (
      <>
        <Button size="sm" variant="outline" disabled={busy} onPress={() => setConfirmOff(true)}>{t('encryption.backup_server_skip', 'Finish without it')}</Button>
        <Button size="sm" loading={busy} disabled={busy} onPress={() => void finish()}>{t('encryption.backup_server_retry', 'Try again')}</Button>
      </>
    ) : (
      <Button size="sm" loading={busy} disabled={busy} onPress={() => void finish()}>{t('encryption.setup_finish', 'Done')}</Button>
    );
  }

  return (
    <Modal supportedOrientations={MODAL_ORIENTATIONS} visible={visible} transparent animationType="fade" onRequestClose={close}>
      <Pressable accessible={false} style={[styles.backdrop, { paddingBottom: spacing.lg + bottomInset }]} onPress={close}>
        <Pressable accessible={false} style={styles.card} onPress={() => {}}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
            <Text style={styles.title} accessibilityRole="header">{t('encryption.setup_title', 'Set up encryption')}</Text>
            {emails === null && step === 'intro' ? <ActivityIndicator color={c.primary} /> : body}
            {error && <Text style={[styles.note, { color: c.error }]}>{error}</Text>}
          </ScrollView>
          {footer && <View style={styles.footer}>{footer}</View>}
        </Pressable>
      </Pressable>
      <UnderstandDialog
        visible={confirmOff}
        title={t('encryption.backup_server_off_title', 'Go without a server backup?')}
        confirmText={t('encryption.backup_server_off_confirm', 'No server backup')}
        onConfirm={() => { setConfirmOff(false); setOnServer(false); setUploadFailed(false); setError(null); }}
        onCancel={() => setConfirmOff(false)}
      />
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
    row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, paddingVertical: spacing.xs },
    rowLabel: { ...typography.body, color: c.text, flex: 1 },
    words: {
      flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, padding: spacing.md,
      borderWidth: 1, borderColor: c.border, borderRadius: radius.sm,
    },
    word: { width: '30%', fontFamily: 'monospace', fontSize: 14, color: c.text },
    buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    center: { alignItems: 'center', gap: spacing.md, paddingVertical: spacing.lg },
    footer: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm, marginTop: spacing.md },
  });
}
