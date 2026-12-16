import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { SettingsSection, SettingItem, ToggleSwitch } from './settings-section';
import { FormatPills } from './EncryptionTabs';
import Dialog from '../Dialog';
import { spacing, typography, type ThemePalette } from '../../theme/tokens';
import { useColors } from '../../theme/colors';
import { useLocaleStore } from '../../stores/locale-store';
import { useSettingsStore } from '../../stores/settings-store';
import { toast } from '../../stores/toast-store';
import { calendarErrorText, calendarKeyOpen, onCalendarKeyChange, setEncryptCalendar, syncCalendarChoice } from '../../lib/crypto/calendar/calendar-encryption';

type Translate = (key: string, fallback: string, vars?: Record<string, string | number>) => string;

/** What it costs, listed before it is turned on and under the setting. The webmail's plugin lists the same. */
export function calendarCosts(t: Translate): string[] {
  return [
    t('encryption.calendar_cost_apps', 'Other calendar apps, such as Thunderbird or DAVx5, show encrypted events as unreadable text.'),
    t('encryption.calendar_cost_repeating', 'A repeating event is saved as separate events (up to 366), which can\'t be edited as a series.'),
    t('encryption.calendar_cost_reminders', 'An event with a reminder keeps its title and time readable on the server, because the server sends the reminder.'),
  ];
}

/**
 * Settings › Encryption › Calendar: "Encrypt calendar events" (#95), as the
 * webmail's Encryption plugin has it (its src/rootiest/ui/Calendar.tsx). Off
 * by default; turning it on lists what it costs first. The caller shows it
 * only where it is offered (calendarSettingShown): an account with the key
 * service and a key of its own, never a managed key. The switch is kept in
 * rootiest-wks, so the webmail and the app share it.
 */
export function CalendarEncryptionSection() {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const on = useSettingsStore((s) => s.encryptCalendarEvents);
  const [busy, setBusy] = React.useState(false);
  const [asking, setAsking] = React.useState<'on' | 'off' | null>(null);
  const [open, setOpen] = React.useState(() => calendarKeyOpen());

  React.useEffect(() => {
    setOpen(calendarKeyOpen());
    // The webmail may have changed the switch.
    void syncCalendarChoice();
    return onCalendarKeyChange(() => setOpen(calendarKeyOpen()));
  }, []);

  const change = async (next: boolean) => {
    setAsking(null);
    setBusy(true);
    try {
      await setEncryptCalendar(next);
      if (next) toast.success(t('encryption.calendar_turned_on', 'New calendar events are encrypted from now on'));
      else toast.info(t('encryption.calendar_turned_off', 'New calendar events are saved unencrypted again'));
    } catch (err) {
      toast.error(calendarErrorText(err) ?? t('encryption.calendar_switch_failed', 'The setting could not be saved. Check your connection and try again.'));
    } finally {
      setBusy(false);
    }
  };

  const costs = calendarCosts(t);

  return (
    <SettingsSection title={t('encryption.calendar_title', 'Calendar')} badge={<FormatPills formats={['pgp']} />}>
      <SettingItem
        label={t('encryption.calendar_toggle', 'Encrypt calendar events')}
        description={t('encryption.calendar_description', 'New events are encrypted on this device before they are saved. The calendar key that opens them is kept on the server, encrypted to your key, so any device with your key can read them.')}
        noBorder={!on}
      >
        <ToggleSwitch
          checked={on}
          disabled={asking !== null || busy}
          onChange={(next) => setAsking(next ? 'on' : 'off')}
          accessibilityLabel={t('encryption.calendar_toggle', 'Encrypt calendar events')}
        />
      </SettingItem>
      {on && (
        <View style={styles.costs}>
          {costs.map((cost) => <Text key={cost} style={styles.text}>{`• ${cost}`}</Text>)}
          <Text style={[styles.text, styles.status]} accessibilityRole="text">
            {open
              ? t('encryption.calendar_unlocked', 'Your calendar key is open for this session.')
              : t('encryption.calendar_locked', 'Encrypted events open once your key is unlocked.')}
          </Text>
        </View>
      )}

      <Dialog
        visible={asking === 'on'}
        title={t('encryption.calendar_costs_title', 'Encrypt your calendar events?')}
        message={[
          t('encryption.calendar_costs_intro', 'From now on, new events are saved encrypted. Before you turn this on:'),
          ...costs.map((cost) => `• ${cost}`),
        ].join('\n\n')}
        confirmText={t('encryption.calendar_confirm', 'Encrypt my events')}
        onConfirm={() => void change(true)}
        onCancel={() => setAsking(null)}
      />
      <Dialog
        visible={asking === 'off'}
        variant="destructive"
        title={t('encryption.calendar_off_title', 'Stop encrypting calendar events?')}
        message={t('encryption.calendar_off_message', 'New events are saved unencrypted again. Events encrypted while this was on stay encrypted: they still open here with your key, and stay encrypted when you edit them.')}
        confirmText={t('encryption.calendar_off_confirm', 'Stop encrypting')}
        onConfirm={() => void change(false)}
        onCancel={() => setAsking(null)}
      />
    </SettingsSection>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    costs: { gap: spacing.xs, paddingVertical: spacing.sm },
    text: { ...typography.caption, color: c.textMuted },
    status: { paddingTop: spacing.xs, color: c.text },
  });
}
