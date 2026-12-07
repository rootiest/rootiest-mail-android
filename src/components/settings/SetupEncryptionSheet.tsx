import React from 'react';
import { View, Text, StyleSheet, Modal, Pressable, ScrollView, ActivityIndicator } from 'react-native';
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
import { newRecoveryPhrase } from '../../lib/crypto/recovery-phrase';
import { publishMemberKey, setupAddresses, shareBackup, type PublishResult } from '../../lib/crypto/encryption-setup';
import type { Identity } from '../../api/types';
import type { PgpKeyRecord } from '../../stores/crypto-keys-store';
import { memberBackup, setUpMemberKey } from '../../lib/crypto/keyring';
import { biometricPrompt, keyUnlockMode } from '../../lib/crypto/unlock-mode';
import { serverBackupAvailable, storeServerBackup } from '../../api/key-backup-server';
import type { ReleaseStatus } from '../../api/key-release-server';
import { managedKeysPossible, releaseStatus, startManagedSetup, turnOffManaged } from '../../lib/crypto/managed-key';
import { releaseErrorText } from '../../lib/crypto/release-error-text';
import { UnderstandDialog } from './UnderstandDialog';
import { NewPhrasePanel } from './NewPhrasePanel';

type Step = 'intro' | 'addresses' | 'mode' | 'phrase' | 'creating' | 'backup' | 'publish' | 'automatic' | 'done';

/**
 * Set up encryption (rootiest/rootiest-wks#8): make the member's own key on
 * this device in a few plain steps. The recovery phrase is shown and saved
 * before the key is made, so leaving halfway leaves nothing behind; then the
 * key is made, protected with the phrase, and the backup kept on the server
 * (unless the member types "I understand" to go without) and offered as a file.
 * Then the key is published for the member's addresses, automatic
 * encryption is explained with its costs and switched on, and the member is
 * told how to use the key in another mail app (rootiest/rootiest-wks#9).
 *
 * Managed keys (rootiest/rootiest-wks#21): when the key service offers them,
 * the member chooses after the addresses how the key is kept, "You keep your
 * key" first and selected. Managed: one RootiestID sign-in turns managed mode
 * on and gives the phrase the key is made with, with no phrase screens, and
 * the server copy of the backup is not optional (no file: the member
 * couldn't open it).
 */
export function SetupEncryptionSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const bottomInset = useSheetBottomInset(visible);
  const preferredIdentityIds = useSettingsStore((s) => s.preferredIdentityIds);

  const [step, setStep] = React.useState<Step>('intro');
  const [name, setName] = React.useState('');
  const [identities, setIdentities] = React.useState<Identity[]>([]);
  const [record, setRecord] = React.useState<PgpKeyRecord | null>(null);
  const [published, setPublished] = React.useState<PublishResult[] | null>(null);
  const autoEncrypt = useSettingsStore((s) => s.autoEncrypt);
  const autoSign = useSettingsStore((s) => s.autoSign);
  const updateSetting = useSettingsStore((s) => s.updateSetting);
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
  const [release, setRelease] = React.useState<ReleaseStatus | null>(null);
  const [managed, setManaged] = React.useState(false);
  const [signingIn, setSigningIn] = React.useState(false);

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
    setManaged(false);
    setSigningIn(false);
    let live = true;
    if (managedKeysPossible()) {
      releaseStatus(true).then((status) => { if (live) setRelease(status); }).catch(() => { /* not offered */ });
    }
    void (async () => {
      try {
        const [{ getIdentities }, { jmapClient }] = await Promise.all([import('../../api/identity'), import('../../api/jmap-client')]);
        const ids = await getIdentities();
        const login = useAccountStore.getState().getActiveAccount()?.email || jmapClient.username;
        const accountId = jmapClient.connectedAccountId;
        const found = setupAddresses(ids, login, accountId ? preferredIdentityIds[accountId] : undefined);
        if (!live) return;
        setName(found.name);
        setIdentities(ids);
        setEmails(found.emails);
        setChosen(Object.fromEntries(found.emails.map((e) => [e, true])));
      } catch (err) {
        if (live) { setEmails([]); setError(err instanceof Error ? err.message : String(err)); }
      }
    })();
    return () => { live = false; };
  }, [visible, preferredIdentityIds]);

  const picked = (emails ?? []).filter((e) => chosen[e]);

  const toPhrase = () => {
    setManaged(false);
    setPhrase(newRecoveryPhrase());
    setSaved(false);
    setStep('phrase');
  };

  const afterAddresses = () => {
    setError(null);
    if (release?.available) setStep('mode');
    else toPhrase();
  };

  const create = async (opts: { phrase: string; managed: boolean; back: Step }) => {
    setStep('creating');
    setError(null);
    try {
      setRecord(await setUpMemberKey({ name, emails: picked, phrase: opts.phrase, managed: opts.managed, mode: keyUnlockMode(), prompt: biometricPrompt() }));
      setPublished(null);
      setStep('backup');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStep(opts.back);
    }
  };

  const describe = (err: unknown) => releaseErrorText(err, t) ?? (err instanceof Error ? err.message : String(err));

  // "Let Rootiest Solutions manage your key": one sign-in turns managed mode on and gives the phrase.
  const startManaged = async () => {
    setSigningIn(true);
    setError(null);
    let managedPhrase: string;
    try {
      managedPhrase = await startManagedSetup();
    } catch (err) {
      setError(describe(err));
      return;
    } finally {
      setSigningIn(false);
    }
    setManaged(true);
    setPhrase(managedPhrase);
    await create({ phrase: managedPhrase, managed: true, back: 'mode' });
  };

  // "You keep your key", when managed mode was turned on by an earlier set up that wasn't finished:
  // turn it off first (one sign-in), so a new device asks for the phrase, not a sign-in.
  const startOwn = async () => {
    if (!release?.managed) { toPhrase(); return; }
    setSigningIn(true);
    setError(null);
    try {
      await turnOffManaged();
      setRelease({ ...release, managed: false, since: null });
      toPhrase();
    } catch (err) {
      setError(describe(err));
    } finally {
      setSigningIn(false);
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
    setStep('publish');
  };

  const publish = async () => {
    if (!record) return;
    setBusy(true);
    setError(null);
    try {
      setPublished(await publishMemberKey(record, identities));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const done = () => {
    toast.success(t('encryption.setup_done_toast', 'Encryption is set up'));
    onClose();
  };

  // Closing mid-way before the key exists leaves nothing behind; while it is being made, wait.
  const close = () => { if (step !== 'creating' && !busy && !signingIn) onClose(); };

  let body: React.ReactNode;
  let footer: React.ReactNode;
  if (step === 'intro') {
    body = (
      <>
        <Text style={styles.text}>{t('encryption.setup_intro_1', 'Encryption keeps your mail private. When someone writes to you with encryption, only you can read the message: not us, and not anyone it passes through on the way.')}</Text>
        <Text style={styles.text}>{t('encryption.setup_intro_2', 'This makes your own key on this device. It works with people whose mail app supports encryption; mail to and from everyone else stays as it is today.')}</Text>
        <Text style={styles.text}>{release?.available
          ? t('encryption.setup_intro_3_managed', 'Then you choose how your key is kept: with a recovery phrase that only you have, or managed by Rootiest Solutions and unlocked by signing in to RootiestID.')
          : t('encryption.setup_intro_3', 'You\'ll get a recovery phrase of twelve words. It\'s the only way to get your key back if you lose this device, so you\'ll need somewhere safe to keep it.')}</Text>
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
        <Button size="sm" disabled={picked.length === 0} onPress={afterAddresses}>{t('encryption.setup_next', 'Next')}</Button>
      </>
    );
  } else if (step === 'mode') {
    const option = (value: boolean, label: string, description: string) => (
      <Pressable
        accessibilityRole="radio"
        accessibilityState={{ checked: managed === value, disabled: signingIn }}
        disabled={signingIn}
        onPress={() => { setManaged(value); setError(null); }}
        style={[styles.option, managed === value && styles.optionChosen]}
      >
        <Text style={styles.optionLabel}>{`${managed === value ? '●' : '○'}  ${label}`}</Text>
        <Text style={styles.note}>{description}</Text>
      </Pressable>
    );
    body = (
      <>
        <Text style={styles.rowLabel} accessibilityRole="header">{t('encryption.mode_title', 'How do you want to keep your key?')}</Text>
        {option(false, t('encryption.mode_own', 'You keep your key'), t('encryption.mode_own_text', 'Only you can unlock it. You save a recovery phrase, and it\'s the only way back if you lose your devices. Not even Rootiest Solutions can read your encrypted mail.'))}
        {option(true, t('encryption.mode_managed', 'Let Rootiest Solutions manage your key'), t('encryption.mode_managed_text', 'You unlock it by signing in to RootiestID again, on any device, with nothing to write down. In exchange, Rootiest Solutions could read your encrypted mail, and so could anyone who took over our server.'))}
        {managed && <Text style={styles.note}>{t('encryption.mode_managed_next', 'Next you sign in to RootiestID in the browser. It asks for your passkey even if you\'re signed in already.')}</Text>}
        {!managed && release?.managed && <Text style={styles.note}>{t('encryption.mode_unmanage_text', 'You started letting Rootiest Solutions manage a key before. Sign in to RootiestID to turn that off, then you get your recovery phrase.')}</Text>}
      </>
    );
    footer = (
      <>
        <Button size="sm" variant="outline" disabled={signingIn} onPress={() => { setError(null); setStep('addresses'); }}>{t('encryption.setup_back', 'Back')}</Button>
        {managed || release?.managed
          ? <Button size="sm" loading={signingIn} disabled={signingIn} onPress={() => void (managed ? startManaged() : startOwn())}>{t('encryption.sign_in', 'Sign in to RootiestID')}</Button>
          : <Button size="sm" onPress={toPhrase}>{t('encryption.setup_next', 'Next')}</Button>}
      </>
    );
  } else if (step === 'phrase') {
    body = (
      <NewPhrasePanel
        phrase={phrase}
        text={t('encryption.setup_phrase_text', 'This is your recovery phrase. Write it down, or save it in a password manager. Anyone who has it and your backup can read your encrypted mail, so keep it private.')}
        saved={saved}
        onSaved={setSaved}
        onError={setError}
      />
    );
    footer = (
      <>
        <Button size="sm" variant="outline" onPress={() => setStep(release?.available ? 'mode' : 'addresses')}>{t('encryption.setup_back', 'Back')}</Button>
        <Button size="sm" disabled={!saved} onPress={() => void create({ phrase, managed: false, back: 'phrase' })}>{t('encryption.setup_create', 'Make my key')}</Button>
      </>
    );
  } else if (step === 'creating') {
    body = (
      <View style={styles.center}>
        <ActivityIndicator color={c.primary} />
        <Text style={styles.text}>{managed ? t('encryption.setup_managed_creating', 'Signed in. Making your key…') : t('encryption.setup_creating', 'Making your key…')}</Text>
      </View>
    );
    footer = null;
  } else if (step === 'backup' && managed) {
    // The server copy is the key, and the file would open only with the managed phrase.
    body = <Text style={styles.text}>{t('encryption.setup_backup_managed_text', 'Your key is ready. Its backup is kept on the Rootiest server, so you can get your key back on any device by signing in to RootiestID.')}</Text>;
    footer = uploadFailed ? (
      <>
        <Button size="sm" variant="outline" disabled={busy} onPress={() => setConfirmOff(true)}>{t('encryption.backup_server_skip', 'Finish without it')}</Button>
        <Button size="sm" loading={busy} disabled={busy} onPress={() => void finish()}>{t('encryption.backup_server_retry', 'Try again')}</Button>
      </>
    ) : (
      <Button size="sm" loading={busy} disabled={busy} onPress={() => void finish()}>{t('encryption.setup_next', 'Next')}</Button>
    );
  } else if (step === 'backup') {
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
      <Button size="sm" loading={busy} disabled={busy} onPress={() => void finish()}>{t('encryption.setup_next', 'Next')}</Button>
    );
  } else if (step === 'publish') {
    const anySent = !!published?.some((p) => p.sent);
    body = (
      <>
        <Text style={styles.text}>{t('encryption.setup_publish_text', 'Let people find your key. It is sent from each of your addresses to the Rootiest key service, which publishes it so other people\'s mail apps can encrypt mail to you. Only your public key is published; your private key stays on this device.')}</Text>
        {published === null && <Text style={styles.note}>{t('encryption.setup_publish_addresses', 'For: {emails}', { emails: (record?.emails ?? []).join(', ') })}</Text>}
        {published?.length === 0 && <Text style={styles.note}>{t('encryption.setup_publish_none', 'None of your addresses can be published from here.')}</Text>}
        {published?.map((p) => (
          <Text key={p.email} style={[styles.note, { color: p.sent ? c.success : c.error }]}>
            {p.sent
              ? t('encryption.setup_publish_sent', '{email}: sent. You get a reply by mail when it is published, usually within a few minutes.', { email: p.email })
              : t('encryption.setup_publish_failed', '{email}: not sent ({error}). You can publish it later in Settings › Encryption.', { email: p.email, error: p.error ?? '' })}
          </Text>
        ))}
      </>
    );
    footer = published === null ? (
      <>
        <Button size="sm" variant="outline" disabled={busy} onPress={() => setStep('automatic')}>{t('encryption.setup_publish_later', 'Not now')}</Button>
        <Button size="sm" loading={busy} disabled={busy} onPress={() => void publish()}>{t('encryption.setup_publish', 'Publish my key')}</Button>
      </>
    ) : (
      <Button size="sm" onPress={() => setStep('automatic')}>{anySent || published.length === 0 ? t('encryption.setup_next', 'Next') : t('encryption.setup_publish_skip', 'Go on without it')}</Button>
    );
  } else if (step === 'automatic') {
    body = (
      <>
        <Text style={styles.text}>{t('encryption.setup_auto_text', 'The app can encrypt by itself whenever everyone you write to has a published key, and sign what it encrypts so they know it came from you.')}</Text>
        <Text style={styles.note}>{t('encryption.setup_auto_benefit', 'Good: that mail stays private, even from us and the mail servers it passes through.')}</Text>
        <Text style={styles.note}>{t('encryption.setup_auto_cost', 'To know: other mail apps (and iOS Mail or Outlook) show encrypted mail as unreadable until you import your backup there, and encrypted messages can\'t be searched on the server.')}</Text>
        <View style={styles.row}>
          <Text style={styles.rowLabel}>{t('encryption.auto_encrypt', 'Encrypt automatically')}</Text>
          <ToggleSwitch checked={autoEncrypt} onChange={(v) => updateSetting('autoEncrypt', v)} accessibilityLabel={t('encryption.auto_encrypt', 'Encrypt automatically')} />
        </View>
        <View style={styles.row}>
          <Text style={styles.rowLabel}>{t('encryption.sign_unencrypted', 'Also sign mail that isn\'t encrypted')}</Text>
          <ToggleSwitch checked={autoSign} onChange={(v) => updateSetting('autoSign', v)} accessibilityLabel={t('encryption.sign_unencrypted', 'Also sign mail that isn\'t encrypted')} />
        </View>
        <Text style={styles.note}>{t('encryption.sign_unencrypted_note', 'Off is best for most people: some mail apps show a signature on ordinary mail as a strange attachment.')}</Text>
      </>
    );
    footer = <Button size="sm" onPress={() => setStep('done')}>{t('encryption.setup_next', 'Next')}</Button>;
  } else if (step === 'done') {
    body = (
      <>
        <Text style={styles.text}>{t('encryption.setup_done_text', 'You\'re all set. Your key works in this app now.')}</Text>
        <Text style={styles.rowLabel}>{t('encryption.setup_other_apps_title', 'Using another mail app?')}</Text>
        <Text style={styles.note}>{managed
          ? t('encryption.setup_other_apps_text_managed', 'In the Rootiest webmail, use Restore from the server and sign in to RootiestID. Other mail apps can\'t use a key Rootiest Solutions manages; to use your key there, switch to keeping it yourself under How your key is kept.')
          : t('encryption.setup_other_apps_text', 'Import your backup file there (in Thunderbird: Account Settings › End-To-End Encryption › Add Key › Import). When it asks for a passphrase, enter your recovery phrase. In the Rootiest webmail, use Restore from the server.')}</Text>
      </>
    );
    footer = <Button size="sm" onPress={done}>{t('encryption.setup_finish', 'Done')}</Button>;
  }

  return (
    <Modal supportedOrientations={MODAL_ORIENTATIONS} visible={visible} transparent animationType="fade" onRequestClose={close}>
      <View style={[styles.backdrop, { paddingBottom: spacing.lg + bottomInset }]}>
        {/* Behind the card, not around it: a Pressable around the ScrollView takes swipes on its text, so it would not scroll on Android */}
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={close} />
        <View style={styles.card}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
            <Text style={styles.title} accessibilityRole="header">{t('encryption.setup_title', 'Set up encryption')}</Text>
            {emails === null && step === 'intro' ? <ActivityIndicator color={c.primary} /> : body}
            {error && <Text style={[styles.note, { color: c.error }]}>{error}</Text>}
          </ScrollView>
          {footer && <View style={styles.footer}>{footer}</View>}
        </View>
      </View>
      <UnderstandDialog
        visible={confirmOff}
        title={t('encryption.backup_server_off_title', 'Go without a server backup?')}
        confirmText={t('encryption.backup_server_off_confirm', 'No server backup')}
        onConfirm={() => {
          setConfirmOff(false); setOnServer(false); setUploadFailed(false); setError(null);
          // Managed: no toggle to leave off, so going without moves straight on.
          if (managed) setStep('publish');
        }}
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
    buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    center: { alignItems: 'center', gap: spacing.md, paddingVertical: spacing.lg },
    option: { gap: spacing.xs, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: c.border },
    optionChosen: { borderColor: c.primary },
    optionLabel: { ...typography.body, color: c.text, fontWeight: '600' },
    footer: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm, marginTop: spacing.md },
  });
}
