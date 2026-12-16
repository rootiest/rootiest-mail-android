import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Check, StickyNote, UserPlus, X } from '../icons';
import SenderAvatar from '../SenderAvatar';
import { radius, spacing, typography, type ThemePalette } from '../../theme/tokens';
import { useColors } from '../../theme/colors';
import { useLocaleStore } from '../../stores/locale-store';
import { assigneesOf, isDone } from '../../lib/team-mailboxes/keywords';
import { displayName } from '../../lib/team-mailboxes/conversation';
import { shortName } from '../../lib/team-mailboxes/names';
import { AssignSheet } from './AssignSheet';
import { useAssignment } from './use-assignment';
import { useNameLookup, useTeamPeople } from './use-team';
import type { TeamConversation } from './use-team-conversation';

/**
 * Under the subject of a team's mail: who has it, each with an x that takes
 * them off, Assign and Done, and the latest note. Where the user may only
 * read, the names and the Done mark without the buttons.
 */
export function TeamLine({ conversation, onShowNotes }: { conversation: TeamConversation; onShowNotes: () => void }) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const [assigning, setAssigning] = React.useState(false);
  const { context, target, notes } = conversation;
  const { writable, assignTo, takeOff, setDone } = useAssignment(context, target);
  const people = useTeamPeople(context);
  const ids = assigneesOf(target?.keywords);
  useNameLookup(context, people, ids);
  const done = isDone(target?.keywords);
  const written = notes.filter((n) => n.kind === 'note');
  const latest = written[written.length - 1];
  if (!target || (!writable && ids.length === 0 && !done && !latest)) return null;
  // The user first, then in the order the keywords came.
  const ordered = [...ids].sort((a, b) => Number(b === people.selfId) - Number(a === people.selfId));

  return (
    <View style={styles.block}>
      {(writable || ids.length > 0 || done) && (
        <View style={styles.line}>
          {ordered.map((id) => {
            const person = people.byId(id);
            const me = id === people.selfId;
            const named = !!(person?.name || person?.email);
            const full = me ? t('team_assign.you', 'You')
              : person?.name || person?.email || t('team_assign.assigned_unknown', 'Assigned to a team member');
            return (
              <View key={id} style={styles.chip} accessibilityLabel={t('team_assign.assigned_to', 'Assigned to {name}', { name: full })}>
                <SenderAvatar name={person?.name || person?.email || id} email={person?.email} size={20} />
                <Text style={styles.chipText} numberOfLines={1}>
                  {me ? t('team_assign.chip_me', 'Me') : named ? shortName(person) : t('team_assign.chip_assigned', 'Assigned')}
                </Text>
                {writable && (
                  <Pressable
                    onPress={() => takeOff(id)}
                    hitSlop={10}
                    accessibilityRole="button"
                    accessibilityLabel={me ? t('team_assign.unassign_me', 'Unassign me') : t('team_assign.remove_assignee', 'Unassign {name}', { name: full })}
                  >
                    <X size={14} color={c.textMuted} />
                  </Pressable>
                )}
              </View>
            );
          })}
          {writable && (
            <Pressable style={[styles.chip, styles.button, styles.dashed]} hitSlop={6} onPress={() => setAssigning(true)} accessibilityRole="button">
              <UserPlus size={14} color={c.textSecondary} />
              <Text style={styles.buttonText}>{t('team_assign.add_assignee', 'Assign')}</Text>
            </Pressable>
          )}
          {(writable || done) && (
            <Pressable
              style={[styles.chip, styles.button, done && styles.done]}
              hitSlop={6}
              disabled={!writable}
              onPress={() => setDone(!done)}
              accessibilityRole="button"
              accessibilityState={{ selected: done, disabled: !writable }}
              accessibilityLabel={done ? t('team_assign.reopen', 'Reopen') : t('team_assign.mark_done', 'Mark done')}
            >
              <Check size={14} color={done ? c.success : c.textSecondary} />
              <Text style={[styles.buttonText, done && { color: c.success }]}>{t('team_assign.done', 'Done')}</Text>
            </Pressable>
          )}
        </View>
      )}
      {latest && (
        <Pressable style={styles.summary} onPress={onShowNotes} hitSlop={6} accessibilityRole="button">
          <StickyNote size={14} color={c.textMuted} />
          <Text style={styles.summaryText} numberOfLines={1}>
            {t('team_mailboxes.summary_count', '{count, plural, one {# note} other {# notes}}', { count: written.length })}
            {latest.text ? ` · ${t('team_mailboxes.summary_latest', '{name}: {text}', { name: displayName(latest.author), text: latest.text.replace(/\s+/g, ' ') })}` : ''}
          </Text>
        </Pressable>
      )}
      <AssignSheet visible={assigning} onClose={() => setAssigning(false)} context={context} people={people} assigned={ids} onSave={assignTo} />
    </View>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    block: { marginTop: spacing.sm, gap: spacing.sm },
    line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
    chip: {
      flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 30, maxWidth: '100%',
      paddingLeft: 4, paddingRight: spacing.sm, borderWidth: 1, borderColor: c.border, borderRadius: radius.full, backgroundColor: c.surface,
    },
    chipText: { ...typography.caption, color: c.text, flexShrink: 1 },
    button: { paddingHorizontal: spacing.md, backgroundColor: 'transparent' },
    dashed: { borderStyle: 'dashed' },
    buttonText: { ...typography.caption, color: c.textSecondary },
    done: { borderColor: c.success },
    summary: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    summaryText: { ...typography.caption, color: c.textMuted, flex: 1 },
  });
}
