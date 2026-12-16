import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text } from 'react-native';
import { X } from '../icons';
import { radius, spacing, typography, type ThemePalette } from '../../theme/tokens';
import { useColors } from '../../theme/colors';
import { useLocaleStore } from '../../stores/locale-store';
import { TEAM_LIST_FILTERS, type TeamListFilterKey } from '../../lib/team-mailboxes/list-filter';

type Translate = (key: string, fallback?: string) => string;

// Written out so the string harvest finds every key.
function filterLabel(key: TeamListFilterKey, t: Translate): string {
  switch (key) {
    case 'open': return t('team_mailboxes.filter_open', 'Open');
    case 'mine': return t('team_mailboxes.filter_mine', 'Assigned to me');
    case 'mentions': return t('team_mailboxes.filter_mentions', 'Mentions me');
    case 'notes': return t('team_mailboxes.filter_notes', 'With notes');
  }
}

/**
 * Open, Assigned to me, Mentions me and With notes above the list of a team
 * mailbox's folder. One at a time; a tap on the one that is on shows
 * everything again.
 */
export function TeamListFilters({ active, onChange }: {
  active: TeamListFilterKey | undefined;
  onChange: (key: TeamListFilterKey | undefined) => void;
}) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  return (
    <ScrollView
      horizontal
      style={styles.row}
      contentContainerStyle={styles.content}
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      accessibilityLabel={t('team_mailboxes.filter_label', 'Filter')}
      testID="team-list-filters"
    >
      {TEAM_LIST_FILTERS.map((key) => {
        const on = active === key;
        return (
          <Pressable
            key={key}
            style={[styles.chip, on && styles.chipOn]}
            hitSlop={{ top: 8, bottom: 8 }}
            onPress={() => onChange(on ? undefined : key)}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            testID={`team-filter-${key}`}
          >
            <Text style={[styles.text, on && styles.textOn]}>{filterLabel(key, t)}</Text>
            {on && <X size={12} color={c.text} />}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    row: { flexGrow: 0, flexShrink: 0 },
    content: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingBottom: spacing.sm, alignItems: 'center' },
    chip: {
      flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 32, paddingHorizontal: spacing.md,
      borderWidth: 1, borderColor: c.border, borderRadius: radius.full,
    },
    chipOn: { borderColor: c.primary, backgroundColor: c.selection },
    text: { ...typography.caption, color: c.textSecondary },
    textOn: { color: c.text },
  });
}
