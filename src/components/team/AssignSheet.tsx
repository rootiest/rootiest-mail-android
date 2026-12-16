import React from 'react';
import { ActivityIndicator, Animated, Easing, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Check, X } from '../icons';
import Button from '../Button';
import SenderAvatar from '../SenderAvatar';
import { componentSizes, radius, spacing, typography, type ThemePalette } from '../../theme/tokens';
import { useColors } from '../../theme/colors';
import { useLocaleStore } from '../../stores/locale-store';
import { MODAL_ORIENTATIONS } from '../../lib/modal-orientations';
import { useSheetBottomInset } from '../../lib/sheet-bottom-inset';
import { useSheetDrag } from '../../lib/use-sheet-drag';
import { useSheetInsets } from '../../lib/use-layout';
import { assignableList, type AssignablePerson } from '../../lib/team-mailboxes/assignable';
import type { Person, TeamPeople } from '../../lib/team-mailboxes/names';
import { useDirectorySearch, type TeamContext } from './use-team';

interface Props {
  visible: boolean;
  onClose: () => void;
  context: TeamContext;
  people: TeamPeople;
  /** Ticked when the sheet opens. */
  assigned: readonly string[];
  /** Everyone ticked, and the names the sheet knows. */
  onSave: (ids: string[], people: Record<string, Person>) => void;
}

/**
 * "Assign to": the team's people, the user first, and from 3 characters
 * matches from the server's directory. Several can be ticked.
 */
export function AssignSheet({ visible, onClose, context, people, assigned, onSave }: Props) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const bottomInset = useSheetBottomInset(visible);
  const sheetInsets = useSheetInsets();
  const slideY = React.useRef(new Animated.Value(500)).current;
  const overlayOpacity = React.useRef(new Animated.Value(0)).current;
  const dragHandlers = useSheetDrag({ slideY, closedY: 500, onClose });
  const [text, setText] = React.useState('');
  const [chosen, setChosen] = React.useState<string[]>([]);
  // People ticked from a directory search stay named after the text changes.
  const [picked, setPicked] = React.useState<Record<string, AssignablePerson>>({});
  const { found, searching } = useDirectorySearch(visible ? context : null, text);

  React.useEffect(() => {
    Animated.parallel([
      Animated.timing(slideY, { toValue: visible ? 0 : 500, duration: visible ? 220 : 180, easing: visible ? Easing.out(Easing.cubic) : Easing.in(Easing.cubic), useNativeDriver: true }),
      Animated.timing(overlayOpacity, { toValue: visible ? 1 : 0, duration: visible ? 220 : 180, useNativeDriver: true }),
    ]).start();
  }, [visible, slideY, overlayOpacity]);

  // Opened: from the message as it is now.
  React.useEffect(() => {
    if (!visible) return;
    setText('');
    setPicked({});
    setChosen(assigned.map((id) => id.toLowerCase()));
  }, [visible]);

  const listed = assignableList({ people, chosen, picked, found, text });
  const toggle = (person: AssignablePerson) => {
    setChosen((list) => (list.includes(person.id) ? list.filter((id) => id !== person.id) : [...list, person.id]));
    if (person.name || person.email) setPicked((map) => ({ ...map, [person.id]: person }));
  };
  const save = () => {
    const named: Record<string, Person> = {};
    for (const id of chosen) {
      const p = picked[id] ?? people.byId(id);
      if (p && (p.name || p.email)) named[id] = { name: p.name, email: p.email };
    }
    onClose();
    onSave(chosen, named);
  };

  return (
    <Modal supportedOrientations={MODAL_ORIENTATIONS} visible={visible} transparent animationType="none" onRequestClose={onClose} statusBarTranslucent>
      <Animated.View style={[styles.overlay, { opacity: overlayOpacity }]}>
        <Pressable style={styles.fill} onPress={onClose} />
      </Animated.View>
      <Animated.View
        style={[styles.sheet, { paddingBottom: Math.max(bottomInset, spacing.md), transform: [{ translateY: slideY }], ...sheetInsets }]}
      >
        <View {...dragHandlers}>
          <View style={styles.handleHit}><View style={styles.handle} /></View>
          <View style={styles.header}>
            <Text style={styles.title}>{t('team_assign.dialog_title', 'Assign to')}</Text>
            <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('common.close', 'Close')}>
              <X size={18} color={c.textSecondary} />
            </Pressable>
          </View>
        </View>
        <TextInput
          disableFullscreenUI
          value={text}
          onChangeText={setText}
          placeholder={t('team_assign.search_label', 'Name or address')}
          accessibilityLabel={t('team_assign.search_label', 'Name or address')}
          placeholderTextColor={c.mutedForeground}
          autoCapitalize="none"
          autoCorrect={false}
          style={styles.search}
        />
        <ScrollView style={styles.list} bounces={false} keyboardShouldPersistTaps="handled">
          {listed.map((p) => {
            const on = chosen.includes(p.id);
            const me = p.id === people.selfId;
            const name = p.name || p.email || t('team_assign.assigned_unknown', 'Assigned to a team member');
            return (
              <Pressable
                key={p.id}
                onPress={() => toggle(p)}
                style={({ pressed }) => [styles.row, pressed && styles.pressed]}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
              >
                <SenderAvatar name={p.name || p.email || p.id} email={p.email} size={componentSizes.avatarSm} />
                <View style={styles.fill}>
                  <Text style={styles.name} numberOfLines={1}>{me ? `${name} (${t('team_assign.you', 'You')})` : name}</Text>
                  {!!p.email && p.email !== name && <Text style={styles.email} numberOfLines={1}>{p.email}</Text>}
                </View>
                {on && <Check size={18} color={c.primary} />}
              </Pressable>
            );
          })}
          {searching && <ActivityIndicator size="small" color={c.textMuted} style={styles.row} />}
          {listed.length === 0 && !searching && <Text style={styles.empty}>{t('team_assign.no_one_found', 'No one found.')}</Text>}
        </ScrollView>
        <View style={styles.footer}>
          <Button variant="outline" onPress={onClose}>{t('team_assign.cancel', 'Cancel')}</Button>
          <Button onPress={save}>{t('team_assign.save', 'Save')}</Button>
        </View>
      </Animated.View>
    </Modal>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    overlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.5)' },
    fill: { flex: 1 },
    sheet: {
      position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '85%', backgroundColor: c.popover,
      borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, borderTopWidth: 1, borderColor: c.border, paddingTop: spacing.sm,
    },
    handleHit: { alignItems: 'center', paddingTop: spacing.xs, paddingBottom: spacing.sm },
    handle: { width: 36, height: 4, borderRadius: 2, backgroundColor: c.border },
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
    title: { ...typography.bodySemibold, color: c.text },
    search: {
      ...typography.body, color: c.text, marginHorizontal: spacing.lg, marginBottom: spacing.sm, minHeight: 44,
      paddingHorizontal: spacing.md, borderWidth: 1, borderColor: c.border, borderRadius: radius.md,
    },
    list: { flexGrow: 0, flexShrink: 1 },
    row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 52, paddingHorizontal: spacing.lg },
    pressed: { backgroundColor: c.surfaceHover },
    name: { ...typography.body, color: c.text },
    email: { ...typography.caption, color: c.textMuted },
    empty: { ...typography.body, color: c.textMuted, padding: spacing.lg },
    footer: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
  });
}
