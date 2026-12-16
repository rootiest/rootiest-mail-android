import React from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { spacing, radius, typography, type ThemePalette } from '../../theme/tokens';
import { useColors } from '../../theme/colors';
import { useLocaleStore } from '../../stores/locale-store';
import { haptic } from '../../lib/haptics';
import type { EncryptionTabId } from '../../lib/encryption-tabs';

export interface EncryptionTab {
  id: EncryptionTabId;
  label: string;
  content: React.ReactNode;
}

/**
 * The groups of Settings › Encryption, one at a time, as the webmail has
 * them (rootiest-encryption-plugin src/rootiest/ui/SettingsTabs.tsx). The
 * closed ones stay mounted, only not shown: the encryption check above reads
 * what Stored mail found, and what a tab is busy with survives a switch.
 */
export function EncryptionTabs({ tabs, selected, onSelect }: {
  tabs: EncryptionTab[];
  selected: EncryptionTabId;
  onSelect: (id: EncryptionTabId) => void;
}) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  return (
    <View style={styles.container}>
      <View style={styles.row} accessibilityRole="tablist" accessibilityLabel={t('encryption.tab', 'Encryption')}>
        {tabs.map((tab) => {
          const on = tab.id === selected;
          return (
            <Pressable
              key={tab.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              hitSlop={{ top: 4, bottom: 4 }}
              onPress={() => { if (!on) { haptic('selection'); onSelect(tab.id); } }}
              style={({ pressed }) => [styles.tab, on && styles.tabOn, pressed && styles.pressed]}
            >
              <Text style={[styles.tabText, on && styles.tabTextOn]}>{tab.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {tabs.map((tab) => (
        <View key={tab.id} style={tab.id === selected ? styles.panel : styles.closed}>{tab.content}</View>
      ))}
    </View>
  );
}

export type KeyFormat = 'pgp' | 'smime';

/**
 * Pills after a section's title that say which kind of key it is about, as
 * the webmail has them. Not green or amber: in the encryption check those
 * say on and needs attention.
 */
export function FormatPills({ formats }: { formats: KeyFormat[] }) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  return (
    <>
      {formats.map((format) => {
        const color = format === 'pgp' ? c.tags.purple : c.tags.cyan;
        return (
          <View key={format} style={[styles.pill, { backgroundColor: color.bg, borderColor: color.dot }]}>
            <Text style={[styles.pillText, { color: color.text }]}>
              {format === 'pgp' ? t('encryption.group_openpgp', 'OpenPGP') : t('encryption.group_smime', 'S/MIME')}
            </Text>
          </View>
        );
      })}
    </>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    container: { gap: spacing.lg },
    row: {
      flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingBottom: spacing.md,
      borderBottomWidth: 1, borderBottomColor: c.border,
    },
    tab: {
      minHeight: 40, justifyContent: 'center', paddingHorizontal: spacing.lg, paddingVertical: spacing.xs,
      borderRadius: radius.full, borderWidth: 1, borderColor: c.border,
    },
    tabOn: { backgroundColor: c.primary, borderColor: c.primary },
    pressed: { opacity: 0.8 },
    tabText: { ...typography.bodyMedium, color: c.text },
    tabTextOn: { color: c.primaryForeground },
    panel: { gap: spacing.xxl },
    closed: { display: 'none' },
    pill: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.full, paddingHorizontal: spacing.sm, paddingVertical: 1 },
    pillText: { ...typography.small, fontWeight: '600' },
  });
}
