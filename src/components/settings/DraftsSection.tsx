import React from 'react';
import { Text, StyleSheet } from 'react-native';
import { SettingsSection, SettingItem, ToggleSwitch } from './settings-section';
import { FormatPills } from './EncryptionTabs';
import Dialog from '../Dialog';
import Button from '../Button';
import { spacing, typography, type ThemePalette } from '../../theme/tokens';
import { useColors } from '../../theme/colors';
import { useLocaleStore } from '../../stores/locale-store';
import { useSettingsStore } from '../../stores/settings-store';
import { toast } from '../../stores/toast-store';

type Translate = (key: string, fallback: string, vars?: Record<string, string | number>) => string;

/** The costs, listed before it is turned on (rootiest/rootiest-wks#18). The webmail's plugin lists the same. */
export function draftsCosts(t: Translate): string[] {
  return [
    t('encryption.drafts_cost_apps', 'Other mail apps can\'t open your drafts or the files you attach. Only the webmail and Rootiest Mail open them, with your key.'),
    t('encryption.drafts_cost_search', 'Searching on the server doesn\'t find words in your drafts. Subjects and recipients stay searchable.'),
    t('encryption.drafts_cost_unlock', 'Opening a draft needs your key unlocked.'),
  ];
}

/**
 * Settings › Encryption › Drafts: "Encrypt all drafts and attachments"
 * (rootiest/rootiest-wks#18), advanced and off by default: the drafts of
 * mail that goes out encrypted are encrypted anyway. Lists its costs before
 * it is turned on, like "Also encrypt my stored mail".
 *
 * Not offered for a managed key, as stored mail isn't (rootiest-wks #21):
 * Rootiest Solutions could unlock it, so it would protect little at the
 * same costs. If it is on anyway (from before), it says so and offers to stop.
 */
export function DraftsSection({ managed = false }: { managed?: boolean } = {}) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const on = useSettingsStore((s) => s.encryptAllDrafts);
  const updateSetting = useSettingsStore((s) => s.updateSetting);
  const [asking, setAsking] = React.useState<'on' | 'off' | null>(null);

  const change = (next: boolean) => {
    setAsking(null);
    updateSetting('encryptAllDrafts', next);
    if (next) toast.success(t('encryption.drafts_turned_on', 'Every draft is saved encrypted from now on'));
    else toast.info(t('encryption.drafts_turned_off', 'Only drafts of encrypted mail are saved encrypted again'));
  };

  const offDialog = (
    <Dialog
      visible={asking === 'off'}
      variant="destructive"
      title={t('encryption.drafts_off_title', 'Stop encrypting all drafts?')}
      message={t('encryption.drafts_off_message', 'Drafts of mail that goes out unencrypted are saved unencrypted again from their next save. Drafts of mail that goes out encrypted stay encrypted.')}
      confirmText={t('encryption.drafts_off_confirm', 'Stop encrypting')}
      onConfirm={() => change(false)}
      onCancel={() => setAsking(null)}
    />
  );

  if (managed) {
    return (
      <SettingsSection title={t('encryption.drafts_title', 'Drafts')} badge={<FormatPills formats={['pgp']} />}>
        <SettingItem
          label={t('encryption.drafts_toggle', 'Encrypt all drafts and attachments')}
          description={on
            ? t('encryption.drafts_managed_on', 'Every draft is still saved encrypted with your key. That isn\'t offered with a key Rootiest Solutions manages. You can stop it; drafts of mail that goes out encrypted stay encrypted.')
            : t('encryption.drafts_managed', 'Not offered with a key Rootiest Solutions manages: Rootiest Solutions could unlock it, so encrypting every draft would protect little and cost search and other mail apps. Drafts of mail that goes out encrypted are still saved encrypted.')}
          noBorder
        >
          {on && <Button size="sm" variant="outline" onPress={() => setAsking('off')}>{t('encryption.drafts_off_confirm', 'Stop encrypting')}</Button>}
        </SettingItem>
        {offDialog}
      </SettingsSection>
    );
  }

  return (
    <SettingsSection title={t('encryption.drafts_title', 'Drafts')} badge={<FormatPills formats={['pgp']} />}>
      <SettingItem
        label={t('encryption.drafts_toggle', 'Encrypt all drafts and attachments')}
        description={t('encryption.drafts_description', 'Drafts of mail that goes out encrypted, and the files you attach to it, are always saved encrypted with your key. This encrypts the drafts and attachments of all your mail.')}
        noBorder={!on}
      >
        <ToggleSwitch
          checked={on}
          onChange={(next) => setAsking(next ? 'on' : 'off')}
          accessibilityLabel={t('encryption.drafts_toggle', 'Encrypt all drafts and attachments')}
        />
      </SettingItem>
      {on && <Text style={styles.status}>{t('encryption.drafts_on', 'On. Every draft and attachment is saved encrypted with your key.')}</Text>}

      <Dialog
        visible={asking === 'on'}
        title={t('encryption.drafts_costs_title', 'Encrypt all your drafts?')}
        message={[
          t('encryption.drafts_costs_intro', 'From now on, every draft and every file you attach is saved encrypted with your key, until you send it. Before you turn this on:'),
          ...draftsCosts(t).map((cost) => `• ${cost}`),
        ].join('\n\n')}
        confirmText={t('encryption.drafts_confirm', 'Encrypt all drafts')}
        onConfirm={() => change(true)}
        onCancel={() => setAsking(null)}
      />
      {offDialog}
    </SettingsSection>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    status: { ...typography.caption, color: c.textMuted, paddingVertical: spacing.xs },
  });
}
