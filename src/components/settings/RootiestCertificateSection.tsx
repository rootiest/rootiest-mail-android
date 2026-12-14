// Settings > Encryption > Rootiest certificate (rootiest/rootiest-infra#342,
// #95), with the S/MIME settings. Shown only while the member's certificate
// service answers (a signed-in Rootiest member; not when the members CA is
// off). It offers a certificate, or shows the member's current one: its
// first address and how many more (all of them on a long press), its
// expiry, whether each address's SMIMEA record was published, "Publish
// again" after a failed write, "Change addresses", and "Get a new
// certificate" once it has expired. A member with more than one address
// chooses which go on the certificate (at most 20). The work is in
// lib/crypto/rootiest-certificate.ts; the key list above shows the
// certificate as one of the member's S/MIME keys. The webmail's Encryption
// plugin has the same section (its src/rootiest/ui/RootiestCertificate.tsx).

import React from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { SettingsSection } from './settings-section';
import Button from '../Button';
import Badge from '../Badge';
import Dialog from '../Dialog';
import { Check } from '../icons';
import { useColors } from '../../theme/colors';
import { radius, spacing, typography, type ThemePalette } from '../../theme/tokens';
import { useLocaleStore } from '../../stores/locale-store';
import { toast } from '../../stores/toast-store';
import { useVisibleCryptoKeys } from '../../lib/crypto/key-account';
import { isUnlocked } from '../../lib/crypto/keyring';
import { rememberTypedPassphrase, unlockWithoutTyping } from '../../lib/crypto/unlock-mode';
import { shortDate } from '../../lib/crypto/key-labels';
import {
  changeCertificateAddresses, currentCertificate, getManagedCertificate, getOwnCertificate, loadCertificateSection, maintainCertificate,
  MAX_ADDRESSES, publishCertificateAgain, sortAddresses, type RootiestCertificate, type SectionLoad,
} from '../../lib/crypto/rootiest-certificate';
import {
  addressSummary, canConfirm, canTick, certificateErrorText, dnsLines, dnsSummary, sectionState, selectAll, selectNone,
  startChangePicking, startGetPicking, toggleAddress, withoutRefused, type Picking,
} from '../../lib/crypto/rootiest-certificate-view';

// Lets a dialog draw its spinner before work that holds the JS thread.
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

type PassStage = { stage: 'enter' | 'repeat'; addresses?: string[] };

export function RootiestCertificateSection() {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const keys = useVisibleCryptoKeys();

  const [view, setView] = React.useState<SectionLoad | { kind: 'loading' }>({ kind: 'loading' });
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [showAddresses, setShowAddresses] = React.useState(false);
  const [picking, setPicking] = React.useState<Picking | null>(null);
  // Choosing the passphrase of a new key: typed, then typed again.
  const [pass, setPass] = React.useState<PassStage | null>(null);
  const [first, setFirst] = React.useState('');
  const [second, setSecond] = React.useState('');
  const [passError, setPassError] = React.useState<string | null>(null);
  // "Change addresses" with a locked key: its passphrase.
  const [unlockFor, setUnlockFor] = React.useState<string[] | null>(null);
  const [unlockPass, setUnlockPass] = React.useState('');
  const [unlockError, setUnlockError] = React.useState<string | null>(null);
  const [busyText, setBusyText] = React.useState<string | null>(null);
  const alive = React.useRef(true);
  React.useEffect(() => () => { alive.current = false; }, []);

  const load = React.useCallback(async (): Promise<boolean> => {
    const loaded = await loadCertificateSection();
    if (alive.current) setView(loaded);
    return loaded.kind === 'ready';
  }, []);

  React.useEffect(() => {
    void (async () => {
      if (!(await load())) return;
      // Opening the section is a moment to renew too (a key unlocked here, or a managed certificate).
      if ((await maintainCertificate().catch(() => 'failed')) === 'renewed') await load();
    })();
  }, [load]);

  // The key list changes (an unlock, a renewal, a delete): the current certificate is read again.
  const current = React.useMemo(() => currentCertificate(), [keys]);

  if (view.kind !== 'ready') return null;
  const { found, managed } = view;
  const state = sectionState(found, managed, current, { picking: !!picking });
  const available = found.available ? sortAddresses(found.available) : undefined;

  const failed = (err: unknown, kind: 'get' | 'publish' = 'get') => {
    if ((err as { code?: string })?.code === 'not_configured') {
      setView({ kind: 'hidden' });
      return;
    }
    setError(certificateErrorText(t, err, kind));
    setPicking((p) => (p ? { ...p, chosen: withoutRefused(p.chosen, err) } : p));
  };

  const doneToast = (record: RootiestCertificate | undefined) => {
    toast.success(t('encryption.rootiest_cert.done', 'Your Rootiest certificate is ready for {emails}', { emails: record?.rootiest.addresses.join(', ') ?? '' }));
  };

  // ── Getting one ──
  const startGet = () => {
    setError(null);
    if (!state.canPick || !available) {
      getCertificate();
      return;
    }
    setPicking(startGetPicking(available));
  };

  const getCertificate = (addresses?: string[]) => {
    setError(null);
    if (managed) {
      void getManaged(addresses);
      return;
    }
    // As importing a key asks for the passphrase that protects it on this device.
    setFirst('');
    setSecond('');
    setPassError(null);
    setPass({ stage: 'enter', addresses });
  };

  const getManaged = async (addresses?: string[]) => {
    setBusy(true);
    try {
      doneToast(await getManagedCertificate(addresses ? { addresses } : {}));
      if (alive.current) setPicking(null);
    } catch (err) {
      failed(err);
    } finally {
      if (alive.current) setBusy(false);
    }
    await load();
  };

  const confirmPassphrase = async () => {
    if (!pass) return;
    if (pass.stage === 'enter') {
      setPassError(null);
      setSecond('');
      setPass({ ...pass, stage: 'repeat' });
      return;
    }
    if (first !== second) {
      setFirst('');
      setSecond('');
      setPassError(t('encryption.rootiest_cert.passphrase_mismatch', 'The two passphrases don\'t match. Choose one again.'));
      setPass({ ...pass, stage: 'enter' });
      return;
    }
    setBusy(true);
    setBusyText(t('encryption.rootiest_cert.working', 'Getting your certificate…'));
    try {
      await nextFrame();
      const record = await getOwnCertificate(first, pass.addresses ? { addresses: pass.addresses } : {});
      // Kept for next time as "Unlock your keys" says, as for a key you import.
      await rememberTypedPassphrase(record, first);
      doneToast(record);
      if (alive.current) {
        setPass(null);
        setPicking(null);
      }
    } catch (err) {
      if (alive.current) setPass(null);
      failed(err);
    } finally {
      setFirst('');
      setSecond('');
      if (alive.current) {
        setBusy(false);
        setBusyText(null);
      }
    }
    await load();
  };

  // ── Change addresses ──
  const startChange = () => {
    setError(null);
    if (available) setPicking(startChangePicking(current, available));
  };

  const changeAddresses = async (addresses: string[], passphrase?: string) => {
    setBusy(true);
    setError(null);
    try {
      // A member's own key signs for the new certificate: unlocked as it unlocks anywhere, else asked for.
      if (current && !current.rootiest.managed && !passphrase && !isUnlocked(current) && !(await unlockWithoutTyping(current))) {
        setUnlockPass('');
        setUnlockError(null);
        setUnlockFor(addresses);
        return;
      }
      if (passphrase) {
        setBusyText(t('encryption.rootiest_cert.changing', 'Updating your certificate…'));
        await nextFrame();
      }
      const record = await changeCertificateAddresses(addresses, passphrase ? { passphrase } : {});
      if (passphrase && current) await rememberTypedPassphrase(current, passphrase);
      const removed = Object.values(record?.rootiest.smimea ?? {}).includes('removed');
      const emails = record?.rootiest.addresses.join(', ') ?? '';
      toast.success(removed
        ? t('encryption.rootiest_cert.changed_removed', 'Your certificate now covers {emails}. The addresses you left out had their DNS records removed.', { emails })
        : t('encryption.rootiest_cert.changed', 'Your certificate now covers {emails}', { emails }));
      if (alive.current) {
        setPicking(null);
        setUnlockFor(null);
      }
    } catch (err) {
      if ((err as { code?: string })?.code === 'bad_passphrase' && passphrase) {
        setUnlockError(t('encryption.wrong_passphrase', 'That passphrase is not right.'));
        return;
      }
      setUnlockFor(null);
      failed(err);
    } finally {
      setUnlockPass('');
      if (alive.current) {
        setBusy(false);
        setBusyText(null);
      }
    }
    await load();
  };

  const confirmPick = () => {
    if (!picking || !canConfirm(picking.chosen)) return;
    if (picking.mode === 'change') void changeAddresses(picking.chosen);
    else getCertificate(picking.chosen);
  };

  // ── Publish again ──
  const publish = async () => {
    setError(null);
    setBusy(true);
    try {
      await publishCertificateAgain();
      toast.success(t('encryption.rootiest_cert.published_again', 'Your certificate was published again'));
    } catch (err) {
      failed(err, 'publish');
    } finally {
      if (alive.current) setBusy(false);
    }
    await load();
  };

  const summary = addressSummary(state.addresses);
  const showAll = () => Alert.alert(t('encryption.rootiest_cert.pick_title', 'Addresses on your certificate'), state.addresses.join('\n'));
  const lines = current ? dnsLines(t, current) : [];

  return (
    <SettingsSection
      title={t('encryption.rootiest_cert.title', 'Rootiest certificate')}
      description={t('encryption.rootiest_cert.description', 'A certificate for your Rootiest addresses. Anyone who trusts the Rootiest root sees your signed mail as verified and can encrypt mail to you. It\'s valid for one year and renewed automatically.')}
    >
      {current && (
        <Pressable
          onLongPress={state.addresses.length > 1 ? showAll : undefined}
          accessibilityLabel={state.addresses.join(', ')}
          accessibilityHint={state.addresses.length > 1 ? t('encryption.rootiest_cert.all_addresses_hint', 'Long press to see every address') : undefined}
          style={({ pressed }) => [styles.certRow, pressed && styles.pressed]}
        >
          <View style={styles.certTitle}>
            <Text style={styles.certAddress} numberOfLines={1}>{summary.first}</Text>
            {summary.more > 0 && <Badge>{`+${summary.more}`}</Badge>}
            {current.rootiest.managed && <Badge variant="primary">{t('encryption.rootiest_cert.managed_badge', 'Managed')}</Badge>}
            {state.expired && <Badge variant="destructive">{t('encryption.rootiest_cert.expired_badge', 'Expired')}</Badge>}
          </View>
          <Text style={styles.muted}>
            {state.expired
              ? t('encryption.rootiest_cert.expired_on', 'Expired on {date}', { date: shortDate(current.notAfter) })
              : t('encryption.rootiest_cert.valid_until', 'Valid until {date}. It is renewed automatically before then.', { date: shortDate(current.notAfter) })}
          </Text>
        </Pressable>
      )}

      {current && lines.length > 0 && (
        <View style={styles.dns}>
          {/* One line for all addresses; each address's outcome on request */}
          <View style={styles.dnsSummaryRow}>
            <Text style={[styles.muted, styles.flex, state.publishAgain && styles.warning]}>
              {dnsSummary(t, current.rootiest.smimea, state.addresses)}
            </Text>
            <Button size="sm" variant="outline" onPress={() => setShowAddresses((v) => !v)}>
              {showAddresses ? t('encryption.rootiest_cert.hide_addresses', 'Hide addresses') : t('encryption.rootiest_cert.show_addresses', 'Show addresses')}
            </Button>
          </View>
          {showAddresses && lines.map((l) => (
            <Text key={l.address} style={[styles.muted, l.tone === 'warning' && styles.warning]}>{l.text}</Text>
          ))}
        </View>
      )}

      {state.managedNote && (
        <Text style={styles.note}>{t('encryption.rootiest_cert.managed_note', 'Rootiest Solutions keeps this certificate\'s key, as it does your managed OpenPGP key. It unlocks when you sign in to RootiestID.')}</Text>
      )}
      {state.deviceOnly && (
        <Text style={styles.note}>{t('encryption.rootiest_cert.device_only', 'Its key exists only on this device. Your key backup holds your OpenPGP key, not this one. On another device, get a new certificate there; the webmail keeps its own certificate in its Encryption backup.')}</Text>
      )}
      {state.renewOnUnlock && <Text style={styles.note}>{t('encryption.rootiest_cert.renew_on_unlock', 'It\'s renewed the next time you unlock its key.')}</Text>}
      {state.keyElsewhere && (
        <Text style={styles.note}>{t('encryption.rootiest_cert.elsewhere', 'You have a Rootiest certificate, but its key isn\'t on this device. Get a new certificate to use one here; the other keeps working where its key is.')}</Text>
      )}
      {error && <Text style={[styles.note, styles.warning]}>{error}</Text>}

      {picking && available && (
        <View style={styles.picker}>
          <Text style={styles.pickTitle}>{t('encryption.rootiest_cert.pick_title', 'Addresses on your certificate')}</Text>
          <Text style={styles.muted}>{t('encryption.rootiest_cert.pick_note', 'Anyone who gets your certificate sees every address on it. Leave out any you\'d rather not show together.')}</Text>
          {picking.capped && (
            <Text style={[styles.muted, styles.warning]}>
              {t('encryption.rootiest_cert.pick_over', 'You have {total} addresses, and a certificate holds up to {max}. The first {max} are chosen; change them as you like.', { total: available.length, max: MAX_ADDRESSES })}
            </Text>
          )}
          <View style={styles.buttons}>
            <Button size="sm" variant="outline" disabled={busy} onPress={() => setPicking({ ...picking, chosen: selectAll(available) })}>
              {available.length > MAX_ADDRESSES
                ? t('encryption.rootiest_cert.select_first', 'Select the first {max}', { max: MAX_ADDRESSES })
                : t('encryption.rootiest_cert.select_all', 'Select all')}
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onPress={() => setPicking({ ...picking, chosen: selectNone() })}>
              {t('encryption.rootiest_cert.select_none', 'Select none')}
            </Button>
          </View>
          <View accessibilityLabel={t('encryption.rootiest_cert.pick_title', 'Addresses on your certificate')}>
            {available.map((address) => {
              const on = picking.chosen.includes(address);
              const disabled = busy || !canTick(picking.chosen, address);
              return (
                <Pressable
                  key={address}
                  disabled={disabled}
                  onPress={() => setPicking({ ...picking, chosen: toggleAddress(available, picking.chosen, address, !on) })}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on, disabled }}
                  style={({ pressed }) => [styles.checkRow, pressed && styles.pressed, disabled && !on && styles.disabled]}
                >
                  <View style={[styles.checkbox, on && styles.checkboxOn]}>
                    {on && <Check size={13} color={c.primaryForeground} />}
                  </View>
                  <Text style={styles.checkLabel} numberOfLines={1}>{address}</Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={styles.muted}>
            {t('encryption.rootiest_cert.pick_count', '{chosen} of {total} chosen; a certificate holds up to {max}', { chosen: picking.chosen.length, total: available.length, max: MAX_ADDRESSES })}
          </Text>
          <View style={styles.buttons}>
            <Button size="sm" loading={busy} disabled={!canConfirm(picking.chosen)} onPress={confirmPick}>
              {picking.mode === 'change'
                ? t('encryption.rootiest_cert.change_confirm', 'Update certificate')
                : state.keyElsewhere || current
                  ? t('encryption.rootiest_cert.get_new', 'Get a new certificate')
                  : t('encryption.rootiest_cert.get', 'Get a Rootiest certificate')}
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onPress={() => { setPicking(null); setError(null); }}>{t('common.cancel', 'Cancel')}</Button>
          </View>
        </View>
      )}

      {(state.get || state.change || state.publishAgain) && (
        <View style={styles.buttons}>
          {state.get && (
            <Button size="sm" loading={busy} onPress={startGet}>
              {state.get === 'get_new' ? t('encryption.rootiest_cert.get_new', 'Get a new certificate') : t('encryption.rootiest_cert.get', 'Get a Rootiest certificate')}
            </Button>
          )}
          {state.change && (
            <Button size="sm" variant="outline" disabled={busy} onPress={startChange}>{t('encryption.rootiest_cert.change_addresses', 'Change addresses')}</Button>
          )}
          {state.publishAgain && (
            <Button size="sm" variant="outline" loading={busy} onPress={() => void publish()}>{t('encryption.rootiest_cert.publish_again', 'Publish again')}</Button>
          )}
        </View>
      )}

      <Dialog
        visible={!!pass}
        title={pass?.stage === 'repeat'
          ? t('encryption.rootiest_cert.passphrase_repeat_title', 'Enter the passphrase again')
          : t('encryption.rootiest_cert.passphrase_title', 'Protect your new key')}
        message={[
          pass?.stage === 'repeat'
            ? t('encryption.rootiest_cert.passphrase_repeat_message', 'Type it once more, so a typo doesn\'t lock you out of your key.')
            : t('encryption.rootiest_cert.passphrase_message', 'Your certificate\'s key is made on this device and stays here. Choose a passphrase to protect it, as for a key you import. You enter it to unlock the key.'),
          passError,
        ].filter(Boolean).join('\n\n')}
        confirmText={pass?.stage === 'repeat' ? t('encryption.rootiest_cert.get', 'Get a Rootiest certificate') : t('encryption.rootiest_cert.next', 'Next')}
        confirmDisabled={busy || !(pass?.stage === 'repeat' ? second : first)}
        busyText={busyText}
        input={{
          value: pass?.stage === 'repeat' ? second : first,
          onChangeText: pass?.stage === 'repeat' ? setSecond : setFirst,
          placeholder: t('encryption.passphrase', 'Passphrase'),
          props: { secureTextEntry: true, autoCapitalize: 'none', autoCorrect: false, textContentType: 'newPassword' },
        }}
        onConfirm={() => void confirmPassphrase()}
        onCancel={() => { setPass(null); setFirst(''); setSecond(''); }}
      />

      <Dialog
        visible={!!unlockFor}
        title={t('encryption.rootiest_cert.unlock_title', 'Unlock your certificate\'s key')}
        message={[
          t('encryption.rootiest_cert.unlock_message', 'Your new certificate uses the same key. Enter the passphrase that protects it on this device.'),
          unlockError,
        ].filter(Boolean).join('\n\n')}
        confirmText={t('encryption.rootiest_cert.change_confirm', 'Update certificate')}
        confirmDisabled={busy || !unlockPass}
        busyText={busyText}
        input={{
          value: unlockPass,
          onChangeText: setUnlockPass,
          placeholder: t('encryption.passphrase', 'Passphrase'),
          props: { secureTextEntry: true, autoCapitalize: 'none', autoCorrect: false, textContentType: 'password' },
        }}
        onConfirm={() => { if (unlockFor) void changeAddresses(unlockFor, unlockPass); }}
        onCancel={() => { setUnlockFor(null); setUnlockPass(''); }}
      />
    </SettingsSection>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    certRow: { paddingVertical: spacing.sm, gap: spacing.xs },
    pressed: { backgroundColor: c.surfaceHover },
    certTitle: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.xs },
    certAddress: { ...typography.bodyMedium, color: c.text, flexShrink: 1 },
    muted: { ...typography.caption, color: c.textMuted },
    warning: { color: c.warning },
    flex: { flex: 1 },
    note: { ...typography.caption, color: c.textMuted, paddingVertical: spacing.xs },
    dns: { gap: spacing.xs, paddingVertical: spacing.xs },
    dnsSummaryRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    picker: { gap: spacing.sm, paddingVertical: spacing.sm },
    pickTitle: { ...typography.bodyMedium, color: c.text },
    buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingVertical: spacing.sm },
    checkRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 44, paddingHorizontal: spacing.xs },
    disabled: { opacity: 0.5 },
    checkbox: {
      width: 20, height: 20, borderRadius: radius.xs, borderWidth: 1, borderColor: c.border,
      alignItems: 'center', justifyContent: 'center',
    },
    checkboxOn: { backgroundColor: c.primary, borderColor: c.primary },
    checkLabel: { ...typography.body, color: c.text, flex: 1 },
  });
}
