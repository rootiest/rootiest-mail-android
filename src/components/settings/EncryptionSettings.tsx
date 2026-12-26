import React from 'react';
import { View, Text, StyleSheet, Alert, Share, Modal, TextInput, Pressable, ScrollView, ActivityIndicator } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { SettingsSection, SettingItem, ToggleSwitch, Select } from './settings-section';
import { AlertCircle, CheckCircle2 } from '../icons';
import { useSettingsStore } from '../../stores/settings-store';
import Button from '../Button';
import Dialog from '../Dialog';
import { UnlockKeyDialog } from '../crypto/UnlockKeyDialog';
import { PublishKeySheet } from './PublishKeySheet';
import { SetupEncryptionSheet } from './SetupEncryptionSheet';
import { ReplaceKeySheet } from './ReplaceKeySheet';
import { StoredMailSection } from './StoredMailSection';
import { DraftsSection } from './DraftsSection';
import { KeyModeSection } from './KeyModeSection';
import { CalendarEncryptionSection } from './CalendarEncryptionSection';
import { RootiestCertificateSection } from './RootiestCertificateSection';
import { EncryptionCheckSection } from './EncryptionCheckSection';
import { EncryptionTabs, FormatPills } from './EncryptionTabs';
import { SearchHighlightContext } from './search-highlight';
import { encryptionTabFor, type EncryptionTabId } from '../../lib/encryption-tabs';
import type { CheckInput } from '../../lib/crypto/encryption-check';
import type { StoredMailState } from '../../lib/crypto/stored-mail';
import { calendarSettingShown } from '../../lib/crypto/calendar/calendar-encryption';
import { restoreManagedBackup } from '../../lib/crypto/managed-key';
import { usePendingEncryptionAction } from '../../lib/crypto/encryption-prompt';
import { releaseErrorText } from '../../lib/crypto/release-error-text';
import { isStalwartSupported } from '../../api/account-security';
import { spacing, radius, typography, type ThemePalette } from '../../theme/tokens';
import { useColors } from '../../theme/colors';
import { useLocaleStore } from '../../stores/locale-store';
import { isChosenCertificate, isRecordCurrent, type CryptoKeyRecord, type PgpKeyRecord, type SmimeCertRecord } from '../../stores/crypto-keys-store';
import { useVisibleCryptoKeys } from '../../lib/crypto/key-account';
import { toast } from '../../stores/toast-store';
import { MODAL_ORIENTATIONS } from '../../lib/modal-orientations';
import { useSheetBottomInset } from '../../lib/sheet-bottom-inset';
import {
  importPgpKey, importPkcs12File, importCertificate, deleteKey, exportPublic, isUnlocked, lockAll, lockKey, onUnlockChange, changeUnlockMode,
  importKeyFile, memberBackup,
  type KeyUnlockMode,
} from '../../lib/crypto/keyring';
import { isMarkedBackup, KeyBackupFormatError, KeyBackupPhraseError } from '../../lib/crypto/key-backup';
import { removePublishedKeys, shareBackup } from '../../lib/crypto/encryption-setup';
import { deleteServerBackup, fetchServerBackup, serverBackupAvailable, storeServerBackup, KeyBackupServerError } from '../../api/key-backup-server';
import { UnderstandDialog } from './UnderstandDialog';
import { biometricPrompt, keyUnlockMode, rememberTypedPassphrase, unlockWithoutTyping } from '../../lib/crypto/unlock-mode';
import { signWithOf } from '../../lib/crypto/secure-format';
import { canUseBiometricSecrets } from '../../lib/crypto/secret-store';
import { formatFingerprint, keyLabel, shortDate, shortFingerprint, shortKeyName } from '../../lib/crypto/key-labels';
import { base64Decode } from '../../lib/crypto/mime';
import { lookupKey, type KeyLookupResult } from '../../lib/crypto/keyserver';
import { PgpWrongPassphraseError } from '../../lib/crypto/pgp';
import type { SelfTestResult } from '../../lib/crypto/self-test';
import {
  addTrustedIssuers, readIssuerFile, removeTrusted, trustedList, trustSignerCertificate, IssuerRefusedError, type IssuerCandidate, type TrustedView,
} from '../../lib/crypto/smime-trusted';
import { commonName } from '../../lib/crypto/banner-rows';
import { useSmimeTrustStore } from '../../stores/smime-trust-store';

type Translate = (key: string, fallback: string, vars?: Record<string, string | number>) => string;

async function pickFileBytes(types: string[]): Promise<{ bytes: Uint8Array; name: string } | null> {
  const picked = await DocumentPicker.getDocumentAsync({ type: types, copyToCacheDirectory: true, multiple: false });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const asset = picked.assets[0];
  // The picker's copy of the file, which may hold a private key.
  const copy = new File(asset.uri);
  try {
    return { bytes: await copy.bytes(), name: asset.name ?? '' };
  } finally {
    try { copy.delete(); } catch { /* already gone */ }
  }
}

function errorText(err: unknown, t: Translate): string {
  const release = releaseErrorText(err, t);
  if (release) return release;
  if (err instanceof KeyBackupPhraseError) return t('encryption.backup_wrong_phrase', 'That recovery phrase doesn\'t open this backup. Check each word.');
  if (err instanceof KeyBackupFormatError) return t('encryption.backup_not_a_backup', 'This file is not a key backup.');
  if (err instanceof IssuerRefusedError) {
    if (err.reason === 'notCa') return t('encryption.issuers_not_ca', 'This certificate can\'t issue certificates. To trust one person\'s certificate, open a message they signed and choose "Trust this certificate", or import it under Recipient certificates.');
    if (err.reason === 'nameConstraints') return t('encryption.issuers_name_constraints', 'This certificate authority limits which addresses it may vouch for with a kind of name constraint the app can\'t check, so it can\'t be a trusted issuer.');
    return t('encryption.not_a_key', 'This is not a key or certificate the app can read.');
  }
  if (err instanceof KeyBackupServerError) {
    if (err.status === 401) return t('encryption.backup_server_signin', 'The key service did not accept your sign-in. Sign in again, then retry.');
    if (err.status === 429) return t('encryption.backup_server_busy', 'Too many backup requests. Try again later.');
    return t('encryption.backup_server_error', 'The key service could not do that right now ({code}). Try again later.', { code: err.code });
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/wrong passphrase|incorrect key passphrase|wrong password/i.test(msg)) return t('encryption.wrong_passphrase', 'That passphrase is not right.');
  if (/Misformed armored text|Unknown ASCII armor|No valid key|not a PGP|Invalid PKCS#12|ASN\.1/i.test(msg)) return t('encryption.not_a_key', 'This is not a key or certificate the app can read.');
  return msg;
}

/** Use an unlocked key's state in render; re-renders on lock/unlock. */
function useUnlockTick(): number {
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => onUnlockChange(() => setTick((n) => n + 1)), []);
  return tick;
}

/**
 * Settings → Encryption (#58): your OpenPGP keys and S/MIME certificates,
 * other people's public keys and certificates, keyserver lookup, and a check
 * of the device's crypto. It follows the webmail's Encryption settings
 * (rootiest-encryption-plugin src/ui/settings.tsx, #95): the account
 * encryption check, then its tabs in their order (OpenPGP, S/MIME,
 * Contacts' keys, When to encrypt), then one for what only the app has (how
 * keys unlock on this device, the crypto check).
 */
// Lets the dialog draw its spinner before work that holds the JS thread.
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

// The tab last open, kept while the app runs.
let lastTab: EncryptionTabId = 'openpgp';

export function EncryptionSettings() {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const keys = useVisibleCryptoKeys();
  useUnlockTick();

  // A tapped search result opens on the tab it is in, so it is laid out to be scrolled to.
  const searched = React.useContext(SearchHighlightContext)?.label;
  const [tab, setTab] = React.useState<EncryptionTabId>(() => encryptionTabFor(searched, t) ?? lastTab);
  const openTab = React.useCallback((id: EncryptionTabId) => { lastTab = id; setTab(id); }, []);
  React.useEffect(() => {
    const id = encryptionTabFor(searched, t);
    if (id) openTab(id);
  }, [searched, t, openTab]);

  const own = React.useMemo(() => keys.filter((k) => k.hasPrivate), [keys]);
  const hasRecoveryKey = React.useMemo(() => keys.some((k) => k.kind === 'pgp' && k.hasPrivate && k.recovery), [keys]);
  // Managed keys (rootiest-wks #21): the member's keys here are under the managed phrase.
  const managedHere = React.useMemo(() => keys.some((k) => k.kind === 'pgp' && k.hasPrivate && k.recovery && k.managed), [keys]);
  const hasOwnPgp = React.useMemo(() => own.some((k) => k.kind === 'pgp'), [own]);
  // The member's current key and its expiry, for how the key is kept.
  const memberKeyStamp = React.useMemo(() => keys
    .filter((k): k is PgpKeyRecord => k.kind === 'pgp' && k.hasPrivate && !!k.recovery)
    .map((k) => `${k.id}:${k.expiration ?? ''}:${k.revoked ? 'r' : ''}:${k.managed ? 'm' : ''}`).join('|'), [keys]);
  const others = React.useMemo(() => keys.filter((k) => !k.hasPrivate), [keys]);
  const autoEncrypt = useSettingsStore((s) => s.autoEncrypt);
  const autoSign = useSettingsStore((s) => s.autoSign);
  const signWith = useSettingsStore((s) => s.signWith);
  const encryptAllDrafts = useSettingsStore((s) => s.encryptAllDrafts);
  const encryptCalendarEvents = useSettingsStore((s) => s.encryptCalendarEvents);
  useSettingsStore((s) => s.keyUnlock);
  const unlockMode = keyUnlockMode();
  const biometricAvailable = canUseBiometricSecrets();
  const updateSetting = useSettingsStore((s) => s.updateSetting);

  const [busy, setBusy] = React.useState(false);
  const [unlockRecord, setUnlockRecord] = React.useState<CryptoKeyRecord | null>(null);
  const [deleteRecord, setDeleteRecord] = React.useState<CryptoKeyRecord | null>(null);
  const [trustRecord, setTrustRecord] = React.useState<SmimeCertRecord | null>(null);
  const [pasteMode, setPasteMode] = React.useState<'private' | 'public' | null>(null);
  const [pendingPrivate, setPendingPrivate] = React.useState<string | null>(null);
  const [pendingP12, setPendingP12] = React.useState<Uint8Array | null>(null);
  // What a password dialog is doing once its button is pressed (Dialog busyText).
  const [secretWork, setSecretWork] = React.useState<string | null>(null);
  const [secret, setSecret] = React.useState('');
  const [secretError, setSecretError] = React.useState<string | null>(null);
  const [lookupOpen, setLookupOpen] = React.useState(false);
  const [publishRecord, setPublishRecord] = React.useState<PgpKeyRecord | null>(null);
  const [selfTest, setSelfTest] = React.useState<SelfTestResult[] | null>(null);
  const [selfTestRunning, setSelfTestRunning] = React.useState(false);
  const [setupOpen, setSetupOpen] = React.useState(false);
  const [pendingBackup, setPendingBackup] = React.useState<string | null>(null);
  // Why the phrase is asked after a managed restore didn't open the backup.
  const [backupNotice, setBackupNotice] = React.useState<string | null>(null);
  const serverAvailable = React.useMemo(() => serverBackupAvailable(), []);
  // The server copy: unknown until asked, then when it was last saved, or none.
  const [serverCopy, setServerCopy] = React.useState<{ updated: string } | null | 'unknown'>('unknown');
  const [confirmServerDelete, setConfirmServerDelete] = React.useState(false);
  const [replaceOpen, setReplaceOpen] = React.useState(false);
  // Trusted S/MIME issuers and signer certificates: the stored ones, described with the built-in ones.
  const trustedRecords = useSmimeTrustStore((s) => s.trusted);
  const [trusted, setTrusted] = React.useState<TrustedView[]>([]);
  const [pendingIssuers, setPendingIssuers] = React.useState<IssuerCandidate[] | null>(null);
  // The server's stored-mail setting, as Stored mail reads it, for the encryption check: null until read.
  const [storedMail, setStoredMail] = React.useState<StoredMailState | null>(null);
  const [storedMailImported, setStoredMailImported] = React.useState(false);
  const onStoredMail = React.useCallback((state: StoredMailState, importedKey: boolean) => {
    setStoredMail(state);
    setStoredMailImported(importedKey);
  }, []);
  // Keys and certificates whose every address is shown (named by the first one otherwise).
  const [shownAddresses, setShownAddresses] = React.useState<Set<string>>(() => new Set());
  const toggleAddresses = (rowId: string) => setShownAddresses((prev) => {
    const next = new Set(prev);
    if (next.has(rowId)) next.delete(rowId);
    else next.add(rowId);
    return next;
  });

  React.useEffect(() => {
    let live = true;
    trustedList(trustedRecords)
      .then((list) => { if (live) setTrusted(list); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [trustedRecords]);

  React.useEffect(() => {
    if (!serverAvailable || !hasRecoveryKey) return;
    let live = true;
    fetchServerBackup()
      .then((found) => { if (live) setServerCopy(found ? { updated: found.updated } : null); })
      .catch(() => { if (live) setServerCopy('unknown'); });
    return () => { live = false; };
  }, [serverAvailable, hasRecoveryKey]);

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      Alert.alert(t('encryption.tab', 'Encryption'), errorText(err, t));
    } finally {
      setBusy(false);
    }
  };

  // ── import flows ──
  const importArmored = async (armored: string, kind: 'private' | 'public') => {
    if (kind === 'public' || !/BEGIN PGP PRIVATE KEY/.test(armored)) {
      const record = await importPgpKey(armored);
      toast.success(t('encryption.imported', 'Imported {key}', { key: keyLabel(record) }));
      return;
    }
    // Ask for the passphrase only when the key has one.
    try {
      const record = await importPgpKey(armored, '');
      toast.success(t('encryption.imported', 'Imported {key}', { key: keyLabel(record) }));
    } catch (err) {
      if (err instanceof PgpWrongPassphraseError) {
        setSecret('');
        setSecretError(null);
        // A backup asks for the twelve words, in a field made for them.
        if (isMarkedBackup(armored)) setPendingBackup(armored);
        else setPendingPrivate(armored);
        return;
      }
      throw err;
    }
  };

  const pickPgpFile = (kind: 'private' | 'public') => run(async () => {
    const file = await pickFileBytes(['application/pgp-keys', 'text/plain', '*/*']);
    if (!file) return;
    await importArmored(new TextDecoder('utf-8', { fatal: false }).decode(file.bytes), kind);
  });

  const pickP12 = () => run(async () => {
    const file = await pickFileBytes(['application/x-pkcs12', '*/*']);
    if (!file) return;
    setSecret('');
    setSecretError(null);
    setPendingP12(file.bytes);
  });

  const pickCertificate = () => run(async () => {
    const file = await pickFileBytes(['application/pkix-cert', 'application/x-x509-ca-cert', 'application/x-pem-file', '*/*']);
    if (!file) return;
    const record = await importCertificate(file.bytes);
    toast.success(t('encryption.imported', 'Imported {key}', { key: keyLabel(record) }));
  });

  const pickIssuer = () => run(async () => {
    const file = await pickFileBytes(['application/x-x509-ca-cert', 'application/pkix-cert', 'application/x-pem-file', '*/*']);
    if (!file) return;
    setPendingIssuers(await readIssuerFile(file.bytes));
  });

  const confirmIssuers = () => {
    const candidates = pendingIssuers;
    setPendingIssuers(null);
    if (!candidates) return;
    addTrustedIssuers(candidates);
    toast.success(t('encryption.issuers_added', 'Trusted issuer added: {name}', { name: candidates.map((c) => commonName(c.view.subject)).join(', ') }));
  };

  // Subject, validity, fingerprint and name constraints of a trusted issuer or certificate.
  const trustedDetails = (v: TrustedView) => [
    v.builtIn ? t('encryption.issuers_built_in', 'Built into the app') : v.kind === 'signer' ? t('encryption.issuers_single', 'Single certificate') : null,
    v.subject,
    Date.parse(v.notAfter) < Date.now()
      ? t('encryption.expired', 'Expired {date}', { date: shortDate(v.notAfter) })
      : t('encryption.issuers_valid', 'Valid {from} to {until}', { from: shortDate(v.notBefore), until: shortDate(v.notAfter) }),
    `SHA-256 ${v.fingerprint.toUpperCase()}`,
    v.permitted.length ? t('encryption.issuers_permitted', 'Only for: {names}', { names: v.permitted.join(', ') }) : null,
    v.excluded.length ? t('encryption.issuers_excluded', 'Not for: {names}', { names: v.excluded.join(', ') }) : null,
  ].filter(Boolean).join('\n');

  const submitSecret = async () => {
    setBusy(true);
    setSecretError(null);
    setSecretWork(pendingP12
      ? t('encryption.p12_opening', 'Opening the certificate. This can take a while…')
      : t('encryption.passphrase_checking', 'Checking the passphrase…'));
    try {
      await nextFrame();
      let imported: CryptoKeyRecord[];
      if (pendingPrivate) {
        imported = (await importKeyFile(pendingPrivate, secret, unlockMode, biometricPrompt())).slice(0, 1);
      } else {
        imported = await importPkcs12File(pendingP12!, secret);
        for (const record of imported) await rememberTypedPassphrase(record, secret);
      }
      setPendingPrivate(null);
      setPendingP12(null);
      setSecret('');
      toast.success(t('encryption.imported', 'Imported {key}', { key: imported.map(keyLabel).join(', ') }));
    } catch (err) {
      setSecretError(errorText(err, t));
    } finally {
      setSecretWork(null);
      setBusy(false);
    }
  };

  // ── key backups (rootiest/rootiest-wks#8) ──
  const downloadBackup = () => run(async () => {
    await shareBackup(await memberBackup(), t('encryption.backup_download', 'Download backup'));
  });

  const confirmRemovePublished = () => {
    Alert.alert(
      t('encryption.remove_published_title', 'Remove your published key?'),
      t('encryption.remove_published_message', 'If you lost your key and its backup, take the old key out of the key directory, so nobody encrypts mail you can no longer read. Then set up encryption again.'),
      [
        { text: t('common.cancel', 'Cancel'), style: 'cancel' },
        {
          text: t('encryption.remove_published_confirm', 'Remove'),
          style: 'destructive',
          onPress: () => void run(async () => {
            const { getIdentities } = await import('../../api/identity');
            const results = await removePublishedKeys(await getIdentities());
            if (!results.length) toast.info(t('encryption.remove_published_none', 'None of your addresses has a key directory that takes requests.'));
            else if (results.every((x) => x.sent)) toast.success(t('encryption.remove_published_sent', 'Asked to remove your published key; you get a reply by mail.'));
            else throw new Error(results.filter((x) => !x.sent).map((x) => `${x.email}: ${x.error ?? ''}`).join('\n'));
          }),
        },
      ],
    );
  };

  const saveServerCopy = () => run(async () => {
    const saved = await storeServerBackup(await memberBackup());
    setServerCopy({ updated: saved.updated });
    toast.success(t('encryption.backup_server_saved', 'Your backup is saved on the server'));
  });

  const removeServerCopy = () => run(async () => {
    await deleteServerBackup();
    setServerCopy(null);
    toast.info(t('encryption.backup_server_removed', 'The server copy of your backup is removed'));
  });

  const restoreFromServer = () => run(async () => {
    const found = await fetchServerBackup();
    if (!found) {
      Alert.alert(t('encryption.backup_restore', 'Restore from a backup'), t('encryption.backup_server_none', 'There is no backup of your key on the server.'));
      return;
    }
    setSecret('');
    setSecretError(null);
    setBackupNotice(null);
    if (found.managed) {
      // A managed key: one RootiestID sign-in gives the phrase. A backup it doesn't open is still under the
      // member's own phrase (a switch that didn't finish): ask for that.
      try {
        await restoreManagedBackup(found.backup, unlockMode, biometricPrompt());
        toast.success(t('encryption.backup_restored', 'Your keys are restored from the backup'));
        return;
      } catch (err) {
        if (!(err instanceof KeyBackupPhraseError)) throw err;
        setBackupNotice(t('encryption.restore_managed_phrase_failed', 'The backup on the server is still locked with your recovery phrase. Enter it to restore your key.'));
      }
    }
    setPendingBackup(found.backup);
  });

  // Opened from the "Set up encryption" or "Restore your key" card (EncryptionOnboardingPrompt).
  const pendingAction = usePendingEncryptionAction((s) => s.action);
  React.useEffect(() => {
    if (!pendingAction) return;
    const action = usePendingEncryptionAction.getState().consume();
    openTab('openpgp');
    if (action === 'setup') setSetupOpen(true);
    else if (action === 'restore') void restoreFromServer();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per request
  }, [pendingAction]);

  const submitBackupPhrase = async () => {
    if (!pendingBackup) return;
    setBusy(true);
    setSecretError(null);
    setSecretWork(t('encryption.backup_restoring', 'Restoring your keys…'));
    try {
      await nextFrame();
      await importKeyFile(pendingBackup, secret, unlockMode, biometricPrompt());
      setPendingBackup(null);
      setSecret('');
      toast.success(t('encryption.backup_restored', 'Your keys are restored from the backup'));
    } catch (err) {
      setSecretError(errorText(err, t));
    } finally {
      setSecretWork(null);
      setBusy(false);
    }
  };

  const share = (record: CryptoKeyRecord) => run(async () => {
    await Share.share({ message: await exportPublic(record), title: keyLabel(record) });
  });

  const onUnlockPress = (record: CryptoKeyRecord) => run(async () => {
    if (!(await unlockWithoutTyping(record))) setUnlockRecord(record);
  });

  const changeMode = (next: string) => run(async () => {
    const to = next as KeyUnlockMode;
    if (to === unlockMode) return;
    await changeUnlockMode(unlockMode, to, biometricPrompt());
    updateSetting('keyUnlock', to);
  });

  const unlockModeOptions = [
    { value: 'passphrase', label: t('encryption.unlock_mode_passphrase', 'Type the passphrase') },
    ...(biometricAvailable ? [{ value: 'biometric', label: t('encryption.unlock_mode_biometric', 'Fingerprint or face') }] : []),
    { value: 'device', label: t('encryption.unlock_mode_device', 'With the device') },
  ];
  const unlockModeDescription = unlockMode === 'biometric'
    ? t('encryption.unlock_mode_biometric_description', 'After you type a key\'s passphrase once, it is kept in this device\'s secure hardware behind your fingerprint or face, which then unlocks the key once per app session. Enrolling a new fingerprint clears it.')
    : unlockMode === 'device'
    ? t('encryption.unlock_mode_device_description', 'After you type a key\'s passphrase once, it is kept in this device\'s secure storage like the key itself, and your keys unlock by themselves whenever the device is unlocked.')
    : biometricAvailable
    ? t('encryption.unlock_mode_passphrase_description', 'Type a key\'s passphrase once per app session. It is never stored.')
    : t('encryption.unlock_mode_passphrase_no_biometric', 'Type a key\'s passphrase once per app session. It is never stored. Enroll a fingerprint or face on this device to unlock with it instead.');

  const runSelfTest = async () => {
    setSelfTestRunning(true);
    try {
      const { runCryptoSelfTest } = await import('../../lib/crypto/self-test');
      setSelfTest(await runCryptoSelfTest());
    } finally {
      setSelfTestRunning(false);
    }
  };

  // Keys and certificates by kind, for the OpenPGP, S/MIME and Contacts' keys groups.
  const ownPgp = own.filter((k): k is PgpKeyRecord => k.kind === 'pgp');
  const ownSmime = own.filter((k) => k.kind === 'smime');
  const otherPgp = others.filter((k) => k.kind === 'pgp');
  const otherSmime = others.filter((k) => k.kind === 'smime');
  const calendarShown = calendarSettingShown(ownPgp);
  const storedMailShown = hasOwnPgp && isStalwartSupported();
  const checkInput: CheckInput = {
    hasPgp: hasOwnPgp,
    autoEncrypt,
    smimeCount: ownSmime.length,
    smimeValid: ownSmime.filter((k) => isRecordCurrent(k)).length,
    managed: managedHere,
    storedMail: storedMailShown ? storedMail : hasOwnPgp ? 'unavailable' : 'noKey',
    storedMailImported,
    encryptAllDrafts,
    calendar: calendarShown ? encryptCalendarEvents : 'unavailable',
  };

  const keyRow = (record: CryptoKeyRecord, mine: boolean) => {
    const expires = record.kind === 'pgp' ? record.expiration : record.notAfter;
    const current = isRecordCurrent(record);
    const unlocked = mine && isUnlocked(record);
    const short = shortKeyName(record);
    const rowId = `${record.kind}:${record.id}`;
    const addressesShown = short.more > 0 && shownAddresses.has(rowId);
    const details = [
      record.algorithm,
      shortFingerprint(record.fingerprint),
      expires ? (current ? t('encryption.expires', 'Expires {date}', { date: shortDate(expires) }) : t('encryption.expired', 'Expired {date}', { date: shortDate(expires) })) : null,
      mine ? (unlocked ? t('encryption.unlocked', 'Unlocked') : t('encryption.locked', 'Locked')) : null,
      record.kind === 'pgp' && record.revoked ? t('encryption.replaced_key', 'Replaced: kept to read old mail') : null,
      addressesShown ? short.addresses.join('\n') : null,
    ].filter(Boolean).join('\n');
    return (
      <SettingItem key={rowId} label={short.more > 0 ? `${short.name} +${short.more}` : short.name} description={details}>
        <View style={styles.rowActions}>
          {mine && (unlocked
            ? <Button size="sm" variant="outline" onPress={() => lockKey(record)}>{t('encryption.lock', 'Lock')}</Button>
            : <Button size="sm" variant="outline" onPress={() => onUnlockPress(record)}>{t('encryption.unlock', 'Unlock')}</Button>)}
          {mine && record.kind === 'pgp' && isRecordCurrent(record) && !record.revoked && (
            <Button size="sm" variant="outline" onPress={() => setPublishRecord(record)}>{t('encryption.publish', 'Publish')}</Button>
          )}
          {mine && record.kind === 'pgp' && record.recovery && !record.revoked && (
            <Button size="sm" variant="outline" onPress={() => setReplaceOpen(true)}>{t('encryption.replace_key', 'Replace key')}</Button>
          )}
          {short.more > 0 && (
            <Button size="sm" variant="outline" onPress={() => toggleAddresses(rowId)}>
              {addressesShown ? t('encryption.rootiest_cert.hide_addresses', 'Hide addresses') : t('encryption.rootiest_cert.show_addresses', 'Show addresses')}
            </Button>
          )}
          {record.kind === 'smime' && !isChosenCertificate(record) && (
            <Button size="sm" variant="outline" onPress={() => setTrustRecord(record)}>{t('encryption.banner.trust', 'Trust')}</Button>
          )}
          <Button size="sm" variant="outline" onPress={() => share(record)}>
            {record.kind === 'pgp' ? t('encryption.share_key', 'Share public key') : t('encryption.share_cert', 'Share certificate')}
          </Button>
          <Button size="sm" variant="destructiveOutline" onPress={() => setDeleteRecord(record)}>{t('common.delete', 'Delete')}</Button>
        </View>
      </SettingItem>
    );
  };

  const openpgpTab = (
    <>
      <SettingsSection
        title={t('encryption.pgp_keys_title', 'Your OpenPGP keys')}
        description={t('encryption.pgp_keys_description', 'Sign and decrypt mail with your OpenPGP key. Private keys stay in this device\'s secure storage.')}
      >
        {!hasOwnPgp && (
          <View style={styles.setupCard}>
            <Text style={styles.setupTitle}>{t('encryption.setup_title', 'Set up encryption')}</Text>
            <Text style={styles.setupText}>{t('encryption.setup_card_text', 'Make your own key in a few steps, so people whose mail app supports encryption can write to you privately. No technical knowledge needed.')}</Text>
            <View style={styles.buttons}>
              <Button size="sm" disabled={busy} onPress={() => setSetupOpen(true)}>{t('encryption.setup_title', 'Set up encryption')}</Button>
              {serverAvailable && <Button size="sm" variant="outline" disabled={busy} onPress={restoreFromServer}>{t('encryption.backup_restore_server', 'Restore from the server')}</Button>}
              <Button size="sm" variant="outline" disabled={busy} onPress={() => pickPgpFile('private')}>{t('encryption.import_key_or_backup', 'Import a key or backup')}</Button>
            </View>
            <Pressable accessibilityRole="button" disabled={busy} onPress={confirmRemovePublished}>
              <Text style={styles.link}>{t('encryption.remove_published_link', 'Lost your key and its backup? Remove your published key')}</Text>
            </Pressable>
          </View>
        )}
        {ownPgp.map((k) => keyRow(k, true))}
        <View style={styles.buttons}>
          {hasOwnPgp && <Button size="sm" variant="outline" disabled={busy} onPress={() => pickPgpFile('private')}>{t('encryption.import_key_or_backup', 'Import a key or backup')}</Button>}
          <Button size="sm" variant="outline" disabled={busy} onPress={() => setPasteMode('private')}>{t('encryption.paste_pgp', 'Paste PGP key')}</Button>
        </View>
      </SettingsSection>

      {hasRecoveryKey && serverAvailable && (
        <KeyModeSection
          managedHere={managedHere}
          keyStamp={memberKeyStamp}
          errorText={(err) => errorText(err, t)}
          onServerBackup={() => {
            fetchServerBackup()
              .then((found) => setServerCopy(found ? { updated: found.updated } : null))
              .catch(() => setServerCopy('unknown'));
          }}
        />
      )}

      {hasRecoveryKey && (!managedHere || serverAvailable) && (
        <SettingsSection
          title={t('encryption.backup_title', 'Key backup')}
          description={managedHere
            ? t('encryption.backup_description_managed', 'Your keys are backed up on the Rootiest server. Sign in to RootiestID to get them back on a new device. The file opens only with a phrase Rootiest Solutions keeps, so it isn\'t offered for download.')
            : t('encryption.backup_description', 'A file with your keys that opens with your recovery phrase: on a new device, in the webmail or in another mail app. Save a new one after your keys change.')}
        >
          {!managedHere && (
            <View style={styles.buttons}>
              <Button size="sm" variant="outline" disabled={busy} onPress={downloadBackup}>{t('encryption.backup_download', 'Download backup')}</Button>
            </View>
          )}
          {serverAvailable && (
            <SettingItem
              label={t('encryption.backup_server_title', 'Backup on the server')}
              description={managedHere
                ? (serverCopy && serverCopy !== 'unknown'
                  ? t('encryption.backup_server_kept_managed', 'Kept on the Rootiest server while Rootiest Solutions manages your key. Sign in to RootiestID to get it back on a new device. Saved {date}.', { date: shortDate(serverCopy.updated) })
                  : t('encryption.backup_server_missing_managed', 'Not on the server yet. Save it, so you can get your key back on a new device.'))
                : serverCopy === 'unknown'
                ? t('encryption.backup_server_unknown', 'Your backup can be kept on the Rootiest server, locked with your recovery phrase.')
                : serverCopy
                ? t('encryption.backup_server_kept', 'Kept on the Rootiest server, locked with your recovery phrase. Saved {date}.', { date: shortDate(serverCopy.updated) })
                : t('encryption.backup_server_missing', 'Not on the server. Without a backup, a lost key cannot be recovered.')}
              noBorder
            >
              <View style={styles.rowActions}>
                <Button size="sm" variant="outline" disabled={busy} onPress={saveServerCopy}>
                  {serverCopy && serverCopy !== 'unknown' ? t('encryption.backup_server_update', 'Update') : t('encryption.backup_server_save', 'Save to server')}
                </Button>
                {serverCopy !== null && !managedHere && (
                  <Button size="sm" variant="destructiveOutline" disabled={busy} onPress={() => setConfirmServerDelete(true)}>{t('encryption.backup_server_remove', 'Remove')}</Button>
                )}
              </View>
            </SettingItem>
          )}
        </SettingsSection>
      )}
    </>
  );

  const smimeTab = (
    <>
      <Text style={styles.intro}>{t('encryption.smime_intro', 'S/MIME is the encryption Outlook, Apple Mail and Gmail have built in. Import your certificate here to sign and encrypt with it; mail to people with an OpenPGP key still uses OpenPGP. "Sign with", under "When you write", says which one signs mail that isn\'t encrypted.')}</Text>
      {serverAvailable && <RootiestCertificateSection />}

      <SettingsSection
        title={t('encryption.own_title', 'Your keys')}
        description={t('encryption.smime_keys_description', 'Import a PKCS#12 (.p12/.pfx) file with your certificate and private key. The key stays in this device\'s secure storage.')}
      >
        {ownSmime.length === 0 && <Text style={styles.empty}>{t('encryption.no_own_keys', 'No keys yet.')}</Text>}
        {ownSmime.map((k) => keyRow(k, true))}
        <View style={styles.buttons}>
          <Button size="sm" variant="outline" disabled={busy} onPress={pickP12}>{t('encryption.smime_import', 'Import key')}</Button>
        </View>
      </SettingsSection>

      <SettingsSection
        title={t('encryption.recipient_certs_title', 'Recipient certificates')}
        description={t('encryption.recipient_certs_description', 'Public certificates (PEM/DER) of people you want to send encrypted mail to. Certificates from signed mail are saved automatically.')}
      >
        {otherSmime.length === 0 && <Text style={styles.empty}>{t('encryption.recipient_certs_empty', 'No recipient certificates')}</Text>}
        {otherSmime.map((k) => keyRow(k, false))}
        <View style={styles.buttons}>
          <Button size="sm" variant="outline" disabled={busy} onPress={pickCertificate}>{t('encryption.import_cert', 'Import certificate')}</Button>
        </View>
      </SettingsSection>

      <SettingsSection
        title={t('encryption.issuers_title', 'Trusted issuers')}
        description={t('encryption.issuers_description', 'Mail signed under one of these issuers, or with a certificate you trust, shows as verified. Add the certificate authority your contacts\' certificates come from. Revocation is not checked.')}
      >
        {trusted.length === 0 && <Text style={styles.empty}>{t('encryption.issuers_empty', 'No trusted issuers')}</Text>}
        {trusted.map((v) => (
          <SettingItem
            key={`${v.kind}:${v.fingerprint}`}
            label={v.kind === 'signer' && v.emails?.length ? v.emails.join(', ') : commonName(v.subject)}
            description={trustedDetails(v)}
          >
            {!v.builtIn && (
              <Button size="sm" variant="destructiveOutline" disabled={busy} onPress={() => removeTrusted(v)}>{t('encryption.issuers_remove', 'Remove')}</Button>
            )}
          </SettingItem>
        ))}
        <View style={styles.buttons}>
          <Button size="sm" variant="outline" disabled={busy} onPress={pickIssuer}>{t('encryption.issuers_import', 'Import issuer')}</Button>
        </View>
      </SettingsSection>
    </>
  );

  const contactsTab = (
    <>
      <SettingsSection
        title={t('encryption.recipient_keys_title', 'Recipient public keys')}
        badge={<FormatPills formats={['pgp']} />}
        description={t('encryption.recipient_keys_description', 'Public keys of contacts you send encrypted mail to. Keys from signed mail and keys in your contacts are used too.')}
      >
        {otherPgp.length === 0 && <Text style={styles.empty}>{t('encryption.no_other_keys', 'None yet.')}</Text>}
        {otherPgp.map((k) => keyRow(k, false))}
        <View style={styles.buttons}>
          <Button size="sm" variant="outline" disabled={busy} onPress={() => pickPgpFile('public')}>{t('encryption.import_public_file', 'Import public key file')}</Button>
          <Button size="sm" variant="outline" disabled={busy} onPress={() => setPasteMode('public')}>{t('encryption.paste_public', 'Paste public key')}</Button>
          <Button size="sm" variant="outline" disabled={busy} onPress={() => setLookupOpen(true)}>{t('encryption.find_key_any', 'Find a key')}</Button>
        </View>
      </SettingsSection>
    </>
  );

  const writingTab = (
    <>
      <SettingsSection title={t('encryption.writing_title', 'When you write')} badge={<FormatPills formats={['pgp', 'smime']} />}>
        <SettingItem
          label={t('encryption.sign_unencrypted', 'Also sign mail that isn\'t encrypted')}
          description={t('encryption.sign_unencrypted_description', 'Encrypted mail is always signed. This signs your other mail too, from an address you have a key for. Some mail apps show such a signature as a strange attachment.')}
        >
          <ToggleSwitch checked={autoSign} onChange={(v) => updateSetting('autoSign', v)} />
        </SettingItem>
        <SettingItem
          label={t('encryption.auto_encrypt', 'Encrypt automatically')}
          description={t('encryption.auto_encrypt_description', 'Turn on encryption by itself when every recipient has a key. Keys are looked up in each recipient\'s own key directory (WKD) as you add them, while you have a key of your own.')}
        >
          <ToggleSwitch checked={autoEncrypt} onChange={(v) => updateSetting('autoEncrypt', v)} />
        </SettingItem>
        <SettingItem
          label={t('encryption.sign_with', 'Sign with')}
          description={t('encryption.sign_with_description', 'With both an S/MIME certificate and an OpenPGP key, which one signs mail that isn\'t encrypted. Outlook, Apple Mail and Gmail show S/MIME signatures; OpenPGP ones need a mail app that supports OpenPGP. Encrypted mail uses OpenPGP when every recipient has an OpenPGP key, and S/MIME when every recipient has a certificate.')}
          noBorder
        >
          <Select
            value={signWith}
            onChange={(v) => updateSetting('signWith', signWithOf(v))}
            options={[
              { value: 'smime', label: t('encryption.sign_with_smime', 'S/MIME') },
              { value: 'pgp', label: t('encryption.sign_with_pgp', 'OpenPGP') },
            ]}
          />
        </SettingItem>
      </SettingsSection>

      {storedMailShown && <StoredMailSection keys={ownPgp} managed={managedHere} onState={onStoredMail} />}
      {hasOwnPgp && <DraftsSection managed={managedHere} />}
      {calendarShown && <CalendarEncryptionSection />}
    </>
  );

  // The app's own, which the webmail has no counterpart for
  const deviceTab = (
    <>
      <SettingsSection title={t('encryption.group_device', 'On this device')} badge={<FormatPills formats={['pgp', 'smime']} />}>
        <SettingItem label={t('encryption.unlock_mode', 'Unlock your keys')} description={unlockModeDescription} noBorder={!own.some((k) => isUnlocked(k))}>
          <Select value={unlockMode} onChange={(v) => void changeMode(v)} options={unlockModeOptions} />
        </SettingItem>
        {own.some((k) => isUnlocked(k)) && (
          <SettingItem label={t('encryption.lock_all', 'Lock all keys')} description={t('encryption.lock_all_keys_description', 'Lock every unlocked key until it is unlocked again.')} noBorder>
            <Button size="sm" variant="outline" onPress={() => { lockAll(); toast.info(t('encryption.locked_all', 'Keys locked')); }}>{t('encryption.lock', 'Lock')}</Button>
          </SettingItem>
        )}
      </SettingsSection>

      <SettingsSection
        title={t('encryption.check_title', 'Check encryption support')}
        badge={<FormatPills formats={['pgp', 'smime']} />}
        description={t('encryption.check_description', 'Runs every algorithm PGP and S/MIME use on this device.')}
      >
        <View style={styles.buttons}>
          <Button size="sm" variant="outline" loading={selfTestRunning} disabled={selfTestRunning} onPress={() => void runSelfTest()}>{t('encryption.check_run', 'Run check')}</Button>
        </View>
        {selfTest && selfTest.map((r) => (
          <View key={r.name} style={styles.checkRow}>
            {r.ok ? <CheckCircle2 size={14} color={c.success} /> : <AlertCircle size={14} color={c.error} />}
            <Text style={[styles.checkText, { color: r.ok ? c.success : c.error }]}>
              {`${r.name}${r.error ? ` — ${r.error}` : ''}`}
            </Text>
          </View>
        ))}
      </SettingsSection>
    </>
  );

  return (
    <View style={styles.container}>
      <EncryptionCheckSection input={checkInput} />

      <EncryptionTabs
        selected={tab}
        onSelect={openTab}
        tabs={[
          { id: 'openpgp', label: t('encryption.group_openpgp', 'OpenPGP'), content: openpgpTab },
          { id: 'smime', label: t('encryption.group_smime', 'S/MIME'), content: smimeTab },
          { id: 'contacts', label: t('encryption.group_contacts', 'Contacts\' keys'), content: contactsTab },
          { id: 'writing', label: t('encryption.tab_writing', 'When to encrypt'), content: writingTab },
          { id: 'device', label: t('encryption.group_device', 'On this device'), content: deviceTab },
        ]}
      />

      <UnlockKeyDialog record={unlockRecord} onUnlocked={() => setUnlockRecord(null)} onCancel={() => setUnlockRecord(null)} />

      <Dialog
        visible={!!pendingPrivate || !!pendingP12}
        title={pendingP12 ? t('encryption.p12_password_title', 'Certificate password') : t('encryption.passphrase_title', 'Key passphrase')}
        message={[
          pendingP12
            ? t('encryption.p12_password_check_message', 'Enter the password the .p12 file was exported with.')
            : t('encryption.passphrase_check_message', 'Enter the passphrase of this key. It is checked now.'),
          secretError,
        ].filter(Boolean).join('\n\n')}
        confirmText={t('encryption.import', 'Import')}
        confirmDisabled={busy}
        busyText={secretWork}
        input={{ value: secret, onChangeText: setSecret, placeholder: pendingP12 ? t('encryption.password', 'Password') : t('encryption.passphrase', 'Passphrase'), props: { secureTextEntry: true, autoCapitalize: 'none', autoCorrect: false } }}
        onConfirm={() => void submitSecret()}
        onCancel={() => { setPendingPrivate(null); setPendingP12(null); setSecret(''); }}
      />

      <Dialog
        visible={!!pendingBackup}
        title={t('encryption.backup_restore', 'Restore from a backup')}
        message={[backupNotice, t('encryption.backup_phrase_message', 'Enter the twelve words of your recovery phrase. Spaces, commas or numbers between them are fine.'), secretError].filter(Boolean).join('\n\n')}
        confirmText={t('encryption.backup_restore_confirm', 'Restore')}
        confirmDisabled={busy}
        busyText={secretWork}
        input={{ value: secret, onChangeText: setSecret, placeholder: t('encryption.backup_phrase', 'Recovery phrase'), props: { autoCapitalize: 'none', autoCorrect: false, secureTextEntry: false, multiline: true } }}
        onConfirm={() => void submitBackupPhrase()}
        onCancel={() => { setPendingBackup(null); setBackupNotice(null); setSecret(''); }}
      />

      <Dialog
        visible={!!pendingIssuers}
        title={t('encryption.issuers_confirm_title', 'Trust this issuer?')}
        message={[
          t('encryption.issuers_confirm_message', 'S/MIME mail signed under it will show as verified. Compare the fingerprint with the one the issuer publishes first.'),
          ...(pendingIssuers ?? []).map((c) => `${commonName(c.view.subject)}\n${trustedDetails(c.view)}`),
        ].join('\n\n')}
        confirmText={t('encryption.banner.trust_confirm', 'Trust')}
        onConfirm={confirmIssuers}
        onCancel={() => setPendingIssuers(null)}
      />

      <SetupEncryptionSheet visible={setupOpen} onClose={() => setSetupOpen(false)} onImport={() => { setSetupOpen(false); pickPgpFile('private'); }} />

      <ReplaceKeySheet
        managed={managedHere}
        visible={replaceOpen}
        onClose={() => setReplaceOpen(false)}
        errorText={(err) => errorText(err, t)}
        onServerBackup={(updated) => setServerCopy({ updated })}
      />

      <UnderstandDialog
        visible={confirmServerDelete}
        title={t('encryption.backup_server_remove_title', 'Remove the server backup?')}
        confirmText={t('encryption.backup_server_remove', 'Remove')}
        onConfirm={() => { setConfirmServerDelete(false); void removeServerCopy(); }}
        onCancel={() => setConfirmServerDelete(false)}
      />

      <Dialog
        visible={!!deleteRecord}
        variant="destructive"
        title={t('encryption.delete_title', 'Delete key?')}
        message={deleteRecord?.hasPrivate
          ? t('encryption.delete_private_message', '{key} and its private key are removed from this device. Mail encrypted to it can no longer be read here unless you import it again.', { key: deleteRecord ? keyLabel(deleteRecord) : '' })
          : t('encryption.delete_public_message', '{key} is removed from this device.', { key: deleteRecord ? keyLabel(deleteRecord) : '' })}
        confirmText={t('common.delete', 'Delete')}
        onConfirm={() => { const r = deleteRecord; setDeleteRecord(null); if (r) void run(() => deleteKey(r)); }}
        onCancel={() => setDeleteRecord(null)}
      />

      <Dialog
        visible={!!trustRecord}
        title={t('encryption.banner.trust_title', 'Trust this certificate?')}
        message={trustRecord ? t('encryption.banner.trust_message', 'Messages signed with this certificate will show as verified when they come from {emails}. The app also encrypts mail to these addresses with it. Compare the fingerprint with the sender first.\n\nSHA-256: {fingerprint}', {
          emails: trustRecord.emails.join(', '),
          fingerprint: formatFingerprint(trustRecord.fingerprint),
        }) : undefined}
        confirmText={t('encryption.banner.trust', 'Trust')}
        onConfirm={() => { const r = trustRecord; setTrustRecord(null); if (r) void run(() => trustSignerCertificate(base64Decode(r.certificate), r.emails[0])); }}
        onCancel={() => setTrustRecord(null)}
      />

      <PasteKeySheet
        mode={pasteMode}
        onClose={() => setPasteMode(null)}
        onSubmit={(text) => { const mode = pasteMode!; setPasteMode(null); void run(() => importArmored(text, mode)); }}
      />

      <KeyLookupSheet visible={lookupOpen} onClose={() => setLookupOpen(false)} />

      <PublishKeySheet record={publishRecord} onClose={() => setPublishRecord(null)} />
    </View>
  );
}

function PasteKeySheet({ mode, onClose, onSubmit }: { mode: 'private' | 'public' | null; onClose: () => void; onSubmit: (text: string) => void }) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const [text, setText] = React.useState('');
  const bottomInset = useSheetBottomInset(!!mode);
  React.useEffect(() => { if (mode) setText(''); }, [mode]);
  return (
    <Modal supportedOrientations={MODAL_ORIENTATIONS} visible={!!mode} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable accessible={false} style={[styles.backdrop, { paddingBottom: spacing.lg + bottomInset }]} onPress={onClose}>
        <Pressable accessible={false} style={styles.card} onPress={() => {}}>
          <Text style={styles.cardTitle} accessibilityRole="header">
            {mode === 'private' ? t('encryption.paste_pgp', 'Paste PGP key') : t('encryption.paste_public', 'Paste public key')}
          </Text>
          <TextInput
            value={text}
            onChangeText={setText}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="-----BEGIN PGP ... KEY BLOCK-----"
            placeholderTextColor={c.mutedForeground}
            style={styles.textArea}
            accessibilityLabel={t('encryption.armored_key', 'Armored key')}
          />
          <View style={styles.footer}>
            <Button size="sm" variant="outline" onPress={onClose}>{t('common.cancel', 'Cancel')}</Button>
            <Button size="sm" disabled={!/-----BEGIN PGP/.test(text)} onPress={() => onSubmit(text)}>{t('encryption.import', 'Import')}</Button>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function KeyLookupSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const [query, setQuery] = React.useState('');
  const [result, setResult] = React.useState<KeyLookupResult | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);
  const [searching, setSearching] = React.useState(false);
  const bottomInset = useSheetBottomInset(visible);
  React.useEffect(() => {
    if (visible) { setQuery(''); setResult(null); setMessage(null); }
  }, [visible]);

  const search = async () => {
    setSearching(true);
    setResult(null);
    setMessage(null);
    try {
      const found = await lookupKey(query);
      if (!found) setMessage(t('encryption.lookup_none', 'No key found.'));
      else setResult(found);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  };

  const importFound = async () => {
    if (!result) return;
    try {
      const record = await importPgpKey(result.armored, undefined, result.source);
      toast.success(t('encryption.imported', 'Imported {key}', { key: keyLabel(record) }));
      onClose();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Modal supportedOrientations={MODAL_ORIENTATIONS} visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.backdrop, { paddingBottom: spacing.lg + bottomInset }]}>
        {/* Behind the card, not around it: a Pressable around the ScrollView takes swipes on its text, so it would not scroll on Android */}
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={styles.card}>
          <ScrollView keyboardShouldPersistTaps="handled">
            <Text style={styles.cardTitle} accessibilityRole="header">{t('encryption.find_key_any', 'Find a key')}</Text>
            <Text style={styles.lookupMessage}>{t('encryption.lookup_where', "An address is looked up in its own domain's key directory (WKD), then on keys.openpgp.org. A fingerprint or key ID is looked up on keys.openpgp.org.")}</Text>
            <TextInput
              value={query}
              onChangeText={setQuery}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              placeholder={t('encryption.lookup_placeholder', 'Email address or fingerprint')}
              placeholderTextColor={c.mutedForeground}
              onSubmitEditing={() => void search()}
              style={styles.input}
              accessibilityLabel={t('encryption.lookup_placeholder', 'Email address or fingerprint')}
            />
            {searching && <ActivityIndicator color={c.primary} style={{ marginTop: spacing.md }} />}
            {message && <Text style={styles.lookupMessage}>{message}</Text>}
            {result && (
              <View style={styles.lookupResult}>
                <Text style={styles.lookupUser}>{result.info.userIDs.map((u) => u.raw).join('\n') || result.info.keyID}</Text>
                <Text style={styles.fingerprint} selectable>{formatFingerprint(result.info.fingerprint)}</Text>
                <Text style={[styles.lookupMessage, { color: result.verified || result.source === 'wkd' ? c.success : c.warning }]}>
                  {result.verified
                    ? t('encryption.lookup_verified', 'The key has the fingerprint you searched for.')
                    : result.source === 'wkd'
                    ? t('encryption.lookup_wkd', 'Published for this address by its own domain ({domain}).', { domain: result.query.value.split('@').pop() ?? '' })
                    : t('encryption.lookup_confirm', 'Compare this fingerprint with the one the owner gave you (in person, by phone) before you import it.')}
                </Text>
              </View>
            )}
            <View style={styles.footer}>
              <Button size="sm" variant="outline" onPress={onClose}>{t('common.cancel', 'Cancel')}</Button>
              {result
                ? <Button size="sm" onPress={() => void importFound()}>{t('encryption.import', 'Import')}</Button>
                : <Button size="sm" disabled={!query.trim() || searching} onPress={() => void search()}>{t('encryption.lookup_search', 'Search')}</Button>}
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    container: { gap: spacing.lg },
    intro: { ...typography.body, color: c.mutedForeground },
    empty: { ...typography.body, color: c.textMuted, paddingVertical: spacing.sm },
    buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingVertical: spacing.md },
    rowActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, justifyContent: 'flex-end' },
    checkRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingVertical: 2 },
    checkText: { ...typography.caption, flexShrink: 1 },
    setupCard: { borderWidth: 1, borderColor: c.primary, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs, marginBottom: spacing.md },
    setupTitle: { ...typography.bodyMedium, color: c.text },
    setupText: { ...typography.body, color: c.textMuted },
    link: { ...typography.caption, color: c.primary, paddingTop: spacing.xs },
    backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center', padding: spacing.lg },
    card: {
      width: '100%', maxWidth: 480, maxHeight: '90%', backgroundColor: c.background, borderRadius: radius.md,
      borderWidth: 1, borderColor: c.border, padding: spacing.lg, gap: spacing.sm,
    },
    cardTitle: { ...typography.h3, color: c.text, marginBottom: spacing.sm },
    textArea: {
      minHeight: 160, maxHeight: 320, borderWidth: 1, borderColor: c.border, borderRadius: radius.sm, padding: spacing.sm,
      color: c.text, fontFamily: 'monospace', fontSize: 12, textAlignVertical: 'top',
    },
    input: { borderWidth: 1, borderColor: c.border, borderRadius: radius.sm, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, color: c.text, ...typography.body },
    footer: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm, marginTop: spacing.md },
    lookupMessage: { ...typography.caption, color: c.textMuted, marginTop: spacing.sm },
    lookupResult: { marginTop: spacing.md, gap: spacing.xs },
    lookupUser: { ...typography.bodyMedium, color: c.text },
    fingerprint: { fontFamily: 'monospace', fontSize: 13, color: c.text },
  });
}
