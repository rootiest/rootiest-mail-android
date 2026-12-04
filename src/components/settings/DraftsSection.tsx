import React from 'react';
import { Text, StyleSheet } from 'react-native';
import { SettingsSection, SettingItem, ToggleSwitch } from './settings-section';
import Dialog from '../Dialog';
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
 */
export function DraftsSection() {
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

  return (
    <SettingsSection title={t('encryption.drafts_title', 'Drafts')}>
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
      <Dialog
        visible={asking === 'off'}
        variant="destructive"
        title={t('encryption.drafts_off_title', 'Stop encrypting all drafts?')}
        message={t('encryption.drafts_off_message', 'Drafts of mail that goes out unencrypted are saved unencrypted again from their next save. Drafts of mail that goes out encrypted stay encrypted.')}
        confirmText={t('encryption.drafts_off_confirm', 'Stop encrypting')}
        onConfirm={() => change(false)}
        onCancel={() => setAsking(null)}
      />
    </SettingsSection>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    status: { ...typography.caption, color: c.textMuted, paddingVertical: spacing.xs },
  });
}
