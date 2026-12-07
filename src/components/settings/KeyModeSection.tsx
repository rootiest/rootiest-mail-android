import React from 'react';
import { View, Text, StyleSheet, Modal, Pressable, ScrollView, ActivityIndicator } from 'react-native';
import { SettingsSection, SettingItem } from './settings-section';
import Button from '../Button';
import Dialog from '../Dialog';
import { NewPhrasePanel } from './NewPhrasePanel';
import { spacing, radius, typography, type ThemePalette } from '../../theme/tokens';
import { useColors } from '../../theme/colors';
import { useLocaleStore } from '../../stores/locale-store';
import { toast } from '../../stores/toast-store';
import { MODAL_ORIENTATIONS } from '../../lib/modal-orientations';
import { useSheetBottomInset } from '../../lib/sheet-bottom-inset';
import { newRecoveryPhrase } from '../../lib/crypto/recovery-phrase';
import { shortDate } from '../../lib/crypto/key-labels';
import { biometricPrompt, keyUnlockMode } from '../../lib/crypto/unlock-mode';
import { stopEncryptingStoredMail } from '../../lib/crypto/stored-mail';
import { KeyBackupServerError } from '../../api/key-backup-server';
import { fetchReleaseHistory, type Released, type ReleaseEvent, type ReleaseStatus } from '../../api/key-release-server';
import {
  beginSwitchToOwn, completeSwitchToOwn, finishSwitchToOwn, releaseStatus, switchToManaged,
} from '../../lib/crypto/managed-key';
import { releaseErrorText } from '../../lib/crypto/release-error-text';

type Translate = (key: string, fallback: string, vars?: Record<string, string | number>) => string;

/** How many recent unlocks are listed. */
const HISTORY_SHOWN = 20;

function eventLine(event: ReleaseEvent, t: Translate): string {
  const action = event.action === 'enable'
    ? t('encryption.history_enable', 'Turned on')
    : event.action === 'disable'
    ? t('encryption.history_disable', 'Turned off')
    : t('encryption.history_release', 'Unlocked');
  const client = event.client === 'app'
    ? t('encryption.history_app', 'Rootiest Mail app')
    : event.client === 'webmail'
    ? t('encryption.history_webmail', 'webmail')
    : t('encryption.history_other', 'another app');
  const when = new Date(event.at);
  const parts = [Number.isNaN(when.getTime()) ? event.at : when.toLocaleString(), action, client];
  if (event.result !== 'ok') parts.push(t('encryption.history_refused', 'refused'));
  return parts.join(' · ');
}

/**
 * Settings › Encryption › How your key is kept (rootiest/rootiest-wks#21),
 * when the key service offers managed keys: which of the two modes the
 * member's key is in, switching between them in the order of rootiest-wks
 * docs/key-backup.md ("Switching"), and "Recent unlocks", every phrase the
 * service handed out and every change of mode in the last 30 days. The
 * webmail's Encryption plugin has the same section.
 *
 * The keys here and the server can disagree after a switch stopped halfway
 * (the keys are the member's own, the server still manages: Finish stores
 * the backup and turns managed mode off) or one made on another device (the
 * server no longer manages, the keys here are still under the managed
 * phrase: they work until they're removed from this device, then the backup
 * is restored with the new phrase).
 */
export function KeyModeSection({ managedHere, keyStamp, errorText, onServerBackup }: {
  /** The member's keys on this device are under the managed phrase. */
  managedHere: boolean;
  /** Changes when the member's keys change, to read the mode again. */
  keyStamp: string;
  errorText: (err: unknown) => string;
  onServerBackup: () => void;
}) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const [status, setStatus] = React.useState<ReleaseStatus | null>(null);
  const [history, setHistory] = React.useState<ReleaseEvent[] | null>(null);
  const [historyError, setHistoryError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<'signin' | 'working' | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [askManaged, setAskManaged] = React.useState(false);
  const [askOwn, setAskOwn] = React.useState(false);
  const [askStoredMail, setAskStoredMail] = React.useState(false);
  const [ownPhrase, setOwnPhrase] = React.useState('');
  const [released, setReleased] = React.useState<Released | null>(null);

  const describe = React.useCallback((err: unknown) => releaseErrorText(err, t) ?? errorText(err), [t, errorText]);

  const load = React.useCallback(async (refresh: boolean) => {
    try {
      setStatus(await releaseStatus(refresh));
    } catch {
      setStatus(null);
      return;
    }
    try {
      setHistory(await fetchReleaseHistory());
      setHistoryError(null);
    } catch (err) {
      setHistoryError(describe(err));
    }
  }, [describe]);

  React.useEffect(() => { void load(false); }, [load, keyStamp]);

  if (!status?.available) return null;

  const mode = keyUnlockMode();
  const unfinished = status.managed && !managedHere;
  const elsewhere = !status.managed && managedHere;

  const afterSwitch = async (done: string) => {
    toast.success(done);
    onServerBackup();
    await load(true);
  };

  const toManaged = async () => {
    const phrase = ownPhrase;
    setAskManaged(false);
    setOwnPhrase('');
    setError(null);
    setNotice(null);
    setBusy('signin');
    try {
      const outcome = await switchToManaged(phrase, mode, biometricPrompt(), () => setBusy('working'));
      await afterSwitch(t('encryption.keymode_now_managed', 'Rootiest Solutions manages your key now'));
      if (outcome.storedMailOn) setAskStoredMail(true);
    } catch (err) {
      if (err instanceof KeyBackupServerError) {
        // The keys moved but the backup wasn't stored: they are managed here, and the backup is saved from Key backup.
        setNotice(t('encryption.keymode_backup_failed', 'Your keys are switched, but the backup on the server couldn\'t be updated ({error}). Update it under Backup on the server.', { error: describe(err) }));
        await load(true);
      } else {
        setError(describe(err));
      }
    } finally {
      setBusy(null);
    }
  };

  const beginToOwn = async () => {
    setAskOwn(false);
    setError(null);
    setNotice(null);
    setBusy('signin');
    try {
      setReleased(await beginSwitchToOwn());
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(null);
    }
  };

  const completeToOwn = async (newPhrase: string) => {
    if (!released) return;
    const r = released;
    setReleased(null);
    setError(null);
    setBusy('working');
    try {
      await completeSwitchToOwn(r, newPhrase, mode, biometricPrompt());
      await afterSwitch(t('encryption.keymode_now_own', 'You keep your key now'));
    } catch (err) {
      // Moved here but not finished on the server: Finish does the rest.
      setError(describe(err));
      await load(true);
    } finally {
      setBusy(null);
    }
  };

  const finish = async () => {
    setError(null);
    setBusy('signin');
    try {
      await finishSwitchToOwn();
      await afterSwitch(t('encryption.keymode_now_own', 'You keep your key now'));
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(null);
    }
  };

  const stopStoredMail = async () => {
    setAskStoredMail(false);
    try {
      await stopEncryptingStoredMail();
      toast.info(t('encryption.stored_turned_off', 'New mail is stored as it arrives again'));
    } catch (err) {
      setError(describe(err));
    }
  };

  const description = unfinished
    ? t('encryption.keymode_unfinished', 'Your keys here are locked with your own recovery phrase, but Rootiest Solutions can still unlock the backup it kept. Finish to store your new backup and turn that off.')
    : elsewhere
    ? t('encryption.keymode_elsewhere', 'Your key was switched to one you keep, on another device. It still works here; if you remove it from this device, restore it with your recovery phrase.')
    : status.managed
    ? [
      t('encryption.keymode_managed', 'Rootiest Solutions manages your key. You unlock it by signing in to RootiestID, with nothing to write down. Rootiest Solutions could read your encrypted mail, and so could anyone who took over our server.'),
      status.since ? t('encryption.keymode_since', 'Since {date}.', { date: shortDate(status.since) }) : null,
    ].filter(Boolean).join(' ')
    : t('encryption.keymode_own', 'You keep your key. It\'s locked with your recovery phrase, and only you can unlock it.');

  return (
    <SettingsSection title={t('encryption.keymode_title', 'How your key is kept')}>
      <SettingItem label={status.managed && !unfinished ? t('encryption.mode_managed', 'Let Rootiest Solutions manage your key') : t('encryption.mode_own', 'You keep your key')} description={description}>
        {busy ? (
          <View style={styles.busy}>
            <ActivityIndicator color={c.primary} />
            <Text style={styles.note}>{busy === 'signin'
              ? t('encryption.sign_in_waiting', 'Sign in to RootiestID in the browser.')
              : t('encryption.keymode_switching', 'Changing how your key is kept…')}</Text>
          </View>
        ) : unfinished ? (
          <Button size="sm" onPress={() => void finish()}>{t('encryption.keymode_finish', 'Finish')}</Button>
        ) : elsewhere ? null : status.managed ? (
          <Button size="sm" variant="outline" onPress={() => { setError(null); setAskOwn(true); }}>{t('encryption.keymode_to_own', 'Keep my key myself')}</Button>
        ) : (
          <Button size="sm" variant="outline" onPress={() => { setError(null); setOwnPhrase(''); setAskManaged(true); }}>{t('encryption.keymode_to_managed', 'Let Rootiest Solutions manage my key')}</Button>
        )}
      </SettingItem>
      {(notice || error) && <Text style={[styles.note, styles.error]}>{notice ?? error}</Text>}
      <SettingItem
        label={t('encryption.history_title', 'Recent unlocks')}
        description={t('encryption.history_note', 'Every unlock and change is listed here for 30 days. If you see one you didn\'t make, replace your key and check your RootiestID passkeys.')}
        noBorder
      />
      {historyError && <Text style={styles.note}>{t('encryption.history_failed', 'The list couldn\'t be loaded ({error}).', { error: historyError })}</Text>}
      {history?.length === 0 && <Text style={styles.note}>{t('encryption.history_none', 'None in the last 30 days.')}</Text>}
      {history?.slice(0, HISTORY_SHOWN).map((e, i) => <Text key={`${e.at}-${i}`} style={styles.note}>{eventLine(e, t)}</Text>)}

      <Dialog
        visible={askManaged}
        title={t('encryption.keymode_to_managed_title', 'Let Rootiest Solutions manage your key?')}
        message={[
          t('encryption.keymode_to_managed_text', 'You\'ll unlock your key by signing in to RootiestID instead of with your recovery phrase, which then no longer opens it. In exchange, Rootiest Solutions could read your encrypted mail, and so could anyone who took over our server. Encrypting stored mail isn\'t offered with a key Rootiest Solutions manages.'),
          t('encryption.keymode_to_managed_phrase', 'Enter your recovery phrase once, then sign in to RootiestID.'),
        ].join('\n\n')}
        confirmText={t('encryption.sign_in', 'Sign in to RootiestID')}
        confirmDisabled={!ownPhrase.trim()}
        input={{ value: ownPhrase, onChangeText: setOwnPhrase, placeholder: t('encryption.backup_phrase', 'Recovery phrase'), props: { autoCapitalize: 'none', autoCorrect: false, multiline: true } }}
        onConfirm={() => void toManaged()}
        onCancel={() => { setAskManaged(false); setOwnPhrase(''); }}
      />

      <Dialog
        visible={askOwn}
        title={t('encryption.keymode_to_own_title', 'Keep your key yourself?')}
        message={t('encryption.keymode_to_own_text', 'Sign in to RootiestID to unlock your key. Then you get a recovery phrase to save: from then on only it opens your keys and your backup, and Rootiest Solutions can no longer unlock them.')}
        confirmText={t('encryption.sign_in', 'Sign in to RootiestID')}
        onConfirm={() => void beginToOwn()}
        onCancel={() => setAskOwn(false)}
      />

      <Dialog
        visible={askStoredMail}
        title={t('encryption.keymode_stored_title', 'Stop encrypting stored mail?')}
        message={t('encryption.keymode_stored_text', 'Your stored mail is encrypted with your key. That isn\'t offered with a key Rootiest Solutions manages: Rootiest Solutions could unlock it, so it protects little, and it costs search, previews and other mail apps. Mail stored meanwhile stays encrypted.')}
        confirmText={t('encryption.stored_off_confirm', 'Stop encrypting')}
        cancelText={t('encryption.keymode_stored_keep', 'Keep encrypting')}
        onConfirm={() => void stopStoredMail()}
        onCancel={() => setAskStoredMail(false)}
      />

      <NewOwnPhraseSheet
        visible={!!released}
        onCancel={() => setReleased(null)}
        onSwitch={(phrase) => void completeToOwn(phrase)}
      />
    </SettingsSection>
  );
}

/** The new recovery phrase of a switch to keeping your own key: shown once, saved, then Switch. */
function NewOwnPhraseSheet({ visible, onCancel, onSwitch }: { visible: boolean; onCancel: () => void; onSwitch: (phrase: string) => void }) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const bottomInset = useSheetBottomInset(visible);
  const [phrase, setPhrase] = React.useState('');
  const [saved, setSaved] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!visible) return;
    setPhrase(newRecoveryPhrase());
    setSaved(false);
    setError(null);
  }, [visible]);

  return (
    <Modal supportedOrientations={MODAL_ORIENTATIONS} visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <View style={[styles.backdrop, { paddingBottom: spacing.lg + bottomInset }]}>
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onCancel} />
        <View style={styles.card}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
            <Text style={styles.title} accessibilityRole="header">{t('encryption.keymode_to_own_title', 'Keep your key yourself?')}</Text>
            <NewPhrasePanel
              phrase={phrase}
              text={t('encryption.keymode_to_own_phrase_text', 'This is your recovery phrase. From now on it opens all your keys and your backup, and Rootiest Solutions can no longer unlock them. Write it down, or save it in a password manager. Keep it private.')}
              saved={saved}
              onSaved={setSaved}
              onError={setError}
            />
            {error && <Text style={[styles.note, styles.error]}>{error}</Text>}
          </ScrollView>
          <View style={styles.footer}>
            <Button size="sm" variant="outline" onPress={onCancel}>{t('common.cancel', 'Cancel')}</Button>
            <Button size="sm" disabled={!saved} onPress={() => onSwitch(phrase)}>{t('encryption.keymode_switch', 'Switch')}</Button>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    note: { ...typography.caption, color: c.textMuted, paddingHorizontal: spacing.md },
    error: { color: c.error },
    busy: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center', padding: spacing.lg },
    card: {
      width: '100%', maxWidth: 480, maxHeight: '90%', backgroundColor: c.background, borderRadius: radius.md,
      borderWidth: 1, borderColor: c.border, padding: spacing.lg,
    },
    content: { gap: spacing.md },
    title: { ...typography.h3, color: c.text },
    footer: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm, marginTop: spacing.md },
  });
}
