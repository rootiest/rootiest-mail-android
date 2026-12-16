import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { SettingsSection, SettingItem, ToggleSwitch } from './settings-section';
import { FormatPills } from './EncryptionTabs';
import Button from '../Button';
import Dialog from '../Dialog';
import { spacing, typography, type ThemePalette } from '../../theme/tokens';
import { useColors } from '../../theme/colors';
import { useLocaleStore } from '../../stores/locale-store';
import { toast } from '../../stores/toast-store';
import { AccountSecurityForbiddenError } from '../../api/account-security';
import {
  encryptStoredMail,
  keepStoredMailKeyCurrent,
  readStoredMail,
  stopEncryptingStoredMail,
  type StoredMailState,
} from '../../lib/crypto/stored-mail';

type Translate = (key: string, fallback: string, vars?: Record<string, string | number>) => string;

/** The costs, listed before it is turned on (rootiest/rootiest-wks#12). The webmail's plugin lists the same. */
export function storedMailCosts(t: Translate): string[] {
  return [
    t('encryption.stored_cost_apps', 'Mail apps without your key can\'t read new messages. iOS Mail and Outlook show them as an attachment.'),
    t('encryption.stored_cost_search', 'Searching on the server no longer finds words in the text of new messages. Senders, recipients and subjects stay searchable.'),
    t('encryption.stored_cost_notifications', 'Notifications of new mail show no preview.'),
    t('encryption.stored_cost_off', 'Turning this off later does not decrypt the mail stored while it was on.'),
  ];
}

/**
 * Settings › Encryption › Stored mail: "Also encrypt my stored mail"
 * (rootiest/rootiest-wks#12), never part of setup. Shown with a member key
 * on a server with Stalwart's account settings. Warns when the server's
 * copy of the key is behind or has expired, which stores new mail
 * unencrypted, and offers to update it.
 *
 * Not offered for a managed key (rootiest/rootiest-wks#21): Rootiest
 * Solutions could unlock it, so it would protect little at the same costs.
 * If it is on anyway (from before the switch), the section says so and
 * offers to stop.
 */
export function StoredMailSection({ keyStamp, managed = false, onState }: {
  keyStamp: string;
  managed?: boolean;
  /** What the server does now, for the encryption check; off when it can't be read, as the webmail's check has it. */
  onState?: (state: StoredMailState) => void;
}) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const [state, setState] = React.useState<StoredMailState | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [asking, setAsking] = React.useState<'on' | 'off' | null>(null);

  const describe = React.useCallback((err: unknown) => (err instanceof AccountSecurityForbiddenError
    ? t('encryption.stored_forbidden', 'This sign-in can\'t change your account settings. Sign out and in again, then retry.')
    : err instanceof Error ? err.message : String(err)), [t]);

  const load = React.useCallback(async () => {
    try {
      setState((await readStoredMail()).state);
      setError(null);
    } catch (err) {
      setError(describe(err));
    }
  }, [describe]);

  React.useEffect(() => { void load(); }, [load, keyStamp]);

  React.useEffect(() => {
    if (state) onState?.(state);
    else if (error) onState?.('off');
  }, [state, error, onState]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
      await load();
    }
  };

  const turnOn = () => run(async () => {
    await encryptStoredMail();
    toast.success(t('encryption.stored_turned_on', 'New mail is stored encrypted from now on'));
  });

  const turnOff = () => run(async () => {
    await stopEncryptingStoredMail();
    toast.info(t('encryption.stored_turned_off', 'New mail is stored as it arrives again'));
  });

  const update = () => run(async () => {
    if ((await keepStoredMailKeyCurrent()) === 'updated') toast.success(t('encryption.stored_updated', 'The server has your current key now'));
  });

  const on = state !== null && state !== 'off';
  const status = state === 'on'
    ? t('encryption.stored_on', 'On. New mail is stored encrypted with your key.')
    : state === 'other'
    ? t('encryption.stored_other', 'On, with another key chosen in your account\'s security settings.')
    : state === 'outdated'
    ? t('encryption.stored_outdated', 'The server encrypts with an older copy of your key. Update it, so new mail is encrypted with your current key.')
    : state === 'expired'
    ? t('encryption.stored_expired', 'Your key has expired, so new mail is stored unencrypted. Unlock your key to renew it, and the server gets the renewed key.')
    : null;

  if (managed) {
    const stillOn = on && state !== 'other';
    return (
      <SettingsSection title={t('encryption.stored_title', 'Stored mail')} badge={<FormatPills formats={['pgp']} />}>
        <SettingItem
          label={t('encryption.stored_toggle', 'Also encrypt my stored mail')}
          description={stillOn
            ? t('encryption.stored_managed_on', 'Your stored mail is still encrypted with your key. That isn\'t offered with a key Rootiest Solutions manages. You can stop it; mail stored meanwhile stays encrypted.')
            : t('encryption.stored_managed', 'Not offered with a key Rootiest Solutions manages: Rootiest Solutions could unlock it, so encrypting stored mail would protect little and cost search, previews and other mail apps.')}
          noBorder={!error}
        >
          {stillOn && (
            <Button size="sm" variant="outline" loading={busy} disabled={busy} onPress={() => setAsking('off')}>{t('encryption.stored_off_confirm', 'Stop encrypting')}</Button>
          )}
        </SettingItem>
        {error && <Text style={[styles.status, { color: c.error }]}>{error}</Text>}
        <Dialog
          visible={asking === 'off'}
          variant="destructive"
          title={t('encryption.stored_off_title', 'Stop encrypting stored mail?')}
          message={t('encryption.stored_off_message', 'New mail is stored as it arrives again. Mail stored while this was on stays encrypted and opens only with your key.')}
          confirmText={t('encryption.stored_off_confirm', 'Stop encrypting')}
          onConfirm={() => { setAsking(null); void turnOff(); }}
          onCancel={() => setAsking(null)}
        />
      </SettingsSection>
    );
  }

  return (
    <SettingsSection title={t('encryption.stored_title', 'Stored mail')} badge={<FormatPills formats={['pgp']} />}>
      <SettingItem
        label={t('encryption.stored_toggle', 'Also encrypt my stored mail')}
        description={t('encryption.stored_description', 'The server encrypts each new message with your key before storing it, including mail that arrives unencrypted, so only your key opens it. Subjects and addresses stay readable.')}
        noBorder={!status && !error}
      >
        <ToggleSwitch
          checked={on}
          disabled={busy || state === null}
          onChange={(next) => setAsking(next ? 'on' : 'off')}
          accessibilityLabel={t('encryption.stored_toggle', 'Also encrypt my stored mail')}
        />
      </SettingItem>
      {status && (
        <Text style={[styles.status, (state === 'outdated' || state === 'expired') && { color: c.warning }]}>{status}</Text>
      )}
      {state === 'outdated' && (
        <View style={styles.buttons}>
          <Button size="sm" variant="outline" loading={busy} disabled={busy} onPress={() => void update()}>{t('encryption.stored_update', 'Update the server\'s copy')}</Button>
        </View>
      )}
      {error && <Text style={[styles.status, { color: c.error }]}>{error}</Text>}

      <Dialog
        visible={asking === 'on'}
        title={t('encryption.stored_costs_title', 'Encrypt your stored mail?')}
        message={[
          t('encryption.stored_costs_intro', 'From now on, every new message is stored encrypted with your key. Before you turn this on:'),
          ...storedMailCosts(t).map((cost) => `• ${cost}`),
        ].join('\n\n')}
        confirmText={t('encryption.stored_confirm', 'Encrypt my stored mail')}
        onConfirm={() => { setAsking(null); void turnOn(); }}
        onCancel={() => setAsking(null)}
      />
      <Dialog
        visible={asking === 'off'}
        variant="destructive"
        title={t('encryption.stored_off_title', 'Stop encrypting stored mail?')}
        message={t('encryption.stored_off_message', 'New mail is stored as it arrives again. Mail stored while this was on stays encrypted and opens only with your key.')}
        confirmText={t('encryption.stored_off_confirm', 'Stop encrypting')}
        onConfirm={() => { setAsking(null); void turnOff(); }}
        onCancel={() => setAsking(null)}
      />
    </SettingsSection>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    status: { ...typography.caption, color: c.textMuted, paddingVertical: spacing.xs },
    buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingVertical: spacing.sm },
  });
}
