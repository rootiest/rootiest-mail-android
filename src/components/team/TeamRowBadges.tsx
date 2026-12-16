import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Check, StickyNote, User } from '../icons';
import { radius, typography, type ThemePalette } from '../../theme/tokens';
import { useColors } from '../../theme/colors';
import { useLocaleStore } from '../../stores/locale-store';
import type { Email } from '../../api/types';
import { assigneesOf, isDone } from '../../lib/team-mailboxes/keywords';
import { shortName, type TeamPeople } from '../../lib/team-mailboxes/names';
import { noteKeyFor } from '../../lib/team-mailboxes/note-format';
import { rowNotesInfo, useTeamMailboxStore } from '../../stores/team-mailbox-store';
import { useNameLookup, useTeam, useTeamPeople, type TeamContext } from './use-team';

/** What the rows of a team's folder need, read once by the list. */
export interface TeamRows {
  context: TeamContext;
  people: TeamPeople;
}

export function useTeamRows(accountId: string | undefined, emails: readonly Email[]): TeamRows | null {
  const context = useTeam(accountId, true);
  const people = useTeamPeople(context);
  const ids = React.useMemo(
    () => (context ? [...new Set(emails.flatMap((e) => assigneesOf(e.keywords)))].sort() : []),
    [context, emails],
  );
  useNameLookup(context, people, ids);
  return React.useMemo(() => (context ? { context, people } : null), [context, people]);
}

/**
 * On a row of a team's folder: who has the message, whether it is done, and
 * how many notes its conversation has, with a dot while one by someone else
 * is new to the user.
 */
export function TeamRowBadges({ email, team }: { email: Email; team: TeamRows }) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const { context: { ref }, people } = team;
  // As a string, so a note elsewhere in the team doesn't draw every row again.
  const info = useTeamMailboxStore((s) => {
    const state = s.teams[ref.key];
    if (!state) return '0';
    const { count, unseen } = rowNotesInfo(state, email.threadId, noteKeyFor(email, ref.accountId));
    return `${count}${unseen ? '+' : ''}`;
  });
  const count = parseInt(info, 10);
  const unseen = info.endsWith('+');
  const ids = assigneesOf(email.keywords);
  const done = isDone(email.keywords);
  if (ids.length === 0 && !done && count === 0) return null;

  const mine = !!people.selfId && ids.includes(people.selfId);
  const first = mine ? null : people.byId(ids[0]);
  const named = !!(first?.name || first?.email);
  const name = mine ? t('team_assign.chip_me', 'Me')
    : first && named ? shortName(first) : t('team_assign.chip_assigned', 'Assigned');
  const full = ids.map((id) => people.byId(id)?.name || people.byId(id)?.email).filter(Boolean).join(', ');
  return (
    <View style={styles.badges}>
      {ids.length > 0 && (
        <View
          style={styles.chip}
          accessible
          accessibilityLabel={mine && ids.length === 1 ? t('team_assign.assigned_to_you', 'Assigned to you')
            : full ? t('team_assign.assigned_to', 'Assigned to {name}', { name: full })
              : t('team_assign.assigned_unknown', 'Assigned to a team member')}
          testID="team-row-assignee"
        >
          <User size={11} color={c.textMuted} />
          <Text style={styles.chipText} numberOfLines={1}>
            {ids.length > 1 ? t('team_assign.chip_more', '{name} +{count}', { name, count: ids.length - 1 }) : name}
          </Text>
        </View>
      )}
      {done && (
        <View style={styles.chip} accessible accessibilityLabel={t('team_assign.marked_done', 'Marked done')} testID="team-row-done">
          <Check size={11} color={c.success} />
          <Text style={[styles.chipText, { color: c.success }]}>{t('team_assign.done', 'Done')}</Text>
        </View>
      )}
      {count > 0 && (
        <View
          style={styles.notes}
          accessible
          accessibilityLabel={unseen
            ? t('team_mailboxes.row_count_new', '{count, plural, one {# note, new} other {# notes, new}}', { count })
            : t('team_mailboxes.summary_count', '{count, plural, one {# note} other {# notes}}', { count })}
          testID={unseen ? 'team-row-notes-new' : 'team-row-notes'}
        >
          <StickyNote size={12} color={c.textMuted} />
          <Text style={styles.chipText}>{count}</Text>
          {unseen && <View style={styles.dot} />}
        </View>
      )}
    </View>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    badges: { flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 6, flexShrink: 0 },
    chip: {
      flexDirection: 'row', alignItems: 'center', gap: 3, maxWidth: 110, paddingHorizontal: 6, paddingVertical: 1,
      borderWidth: 1, borderColor: c.border, borderRadius: radius.full,
    },
    chipText: { ...typography.small, color: c.textSecondary, flexShrink: 1 },
    notes: { flexDirection: 'row', alignItems: 'center', gap: 3 },
    dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: c.unread },
  });
}
