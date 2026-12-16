import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Lock, RotateCcw, Trash2 } from '../icons';
import SenderAvatar from '../SenderAvatar';
import { componentSizes, radius, spacing, typography } from '../../theme/tokens';
import { useColors } from '../../theme/colors';
import { useLocaleStore } from '../../stores/locale-store';
import { useSettingsStore } from '../../stores/settings-store';
import { toast } from '../../stores/toast-store';
import { deleteNote, discardPending, retryNote, type PendingNote } from '../../stores/team-mailbox-store';
import { displayName, noteTime, timelineText } from '../../lib/team-mailboxes/conversation';
import { isOwnNote, type NoteEntry } from '../../lib/team-mailboxes/note-format';
import { splitTextLinks } from '../../lib/linkify-text';
import { openExternalUrl } from '../../lib/open-url';
import type { TeamConversation } from './use-team-conversation';
import { useNameLookup, useTeamPeople } from './use-team';
import { useNoteColors, type NoteColors } from './note-colors';

interface NotesAfterProps {
  conversation: TeamConversation | null;
  messageId: string;
  /** Puts a note that couldn't be saved back into the field. */
  onEdit: (text: string) => void;
}

/** The team's notes and timeline entries that follow one message. */
export function NotesAfter({ conversation, messageId, onEdit }: NotesAfterProps) {
  const entries = conversation?.byMessage.get(messageId) ?? [];
  const pending = conversation && conversation.newestId === messageId ? conversation.pending : [];
  if (!conversation || entries.length + pending.length === 0) return null;
  return <NoteList conversation={conversation} entries={entries} pending={pending} onEdit={onEdit} />;
}

function NoteList({ conversation, entries, pending, onEdit }: {
  conversation: TeamConversation; entries: NoteEntry[]; pending: PendingNote[]; onEdit: (text: string) => void;
}) {
  const c = useColors();
  const note = useNoteColors();
  const styles = React.useMemo(() => makeStyles(note), [note]);
  const t = useLocaleStore((s) => s.t);
  const { context, team } = conversation;
  const people = useTeamPeople(context);
  const named = entries.flatMap((n) => (n.kind === 'note' ? [] : n.mentions.slice(0, 1)));
  useNameLookup(context, people, named);
  const nameOf = (id: string) => people.byId(id)?.name || people.byId(id)?.email || null;

  const remove = async (entry: NoteEntry) => {
    const undo = await deleteNote(context.ref.key, entry.id);
    if (!undo) {
      toast.error(t('team_mailboxes.delete_failed', 'Couldn’t delete the note.'));
      return;
    }
    toast.success(t('team_mailboxes.deleted', 'Note deleted'), {
      action: {
        label: t('team_mailboxes.undo', 'Undo'),
        onPress: () => {
          void undo().then((back) => { if (!back) toast.error(t('team_mailboxes.save_failed', 'Couldn’t save the note.')); });
        },
      },
    });
  };

  return (
    <View style={styles.list}>
      <View style={styles.teamOnly}>
        <Lock size={13} color={c.textMuted} />
        <Text style={[styles.small, { color: c.textMuted }]}>{t('team_mailboxes.team_only', 'Only your team sees this')}</Text>
      </View>
      {entries.map((entry) => (entry.kind === 'note'
        ? (
          <NoteCard
            key={entry.id}
            styles={styles}
            entry={entry}
            onDelete={isOwnNote(entry, team.author?.email) ? () => { void remove(entry); } : undefined}
          />
        )
        : <TimelineLine key={entry.id} entry={entry} text={timelineText(entry, nameOf, t)} styles={styles} color={c.textMuted} />))}
      {pending.map((p) => (
        <PendingCard
          key={p.localId}
          styles={styles}
          pending={p}
          author={team.author ?? { name: '', email: context.client.getUsername() }}
          onRetry={() => {
            if (p.target) void retryNote(context.ref.key, p.localId, p.target);
          }}
          onEdit={() => {
            discardPending(context.ref.key, p.localId);
            onEdit(p.text);
          }}
        />
      ))}
    </View>
  );
}

function useNoteTime(): (at: number) => string {
  const locale = useLocaleStore((s) => s.locale);
  const timeFormat = useSettingsStore((s) => s.timeFormat);
  return (at) => noteTime(at, locale, timeFormat === '12h');
}

type Styles = ReturnType<typeof makeStyles>;

function NoteCard({ entry, onDelete, styles }: { entry: NoteEntry; onDelete?: () => void; styles: Styles }) {
  const c = useColors();
  const colors = useNoteColors();
  const t = useLocaleStore((s) => s.t);
  const name = displayName(entry.author);
  const time = useNoteTime()(entry.at);
  return (
    <View style={styles.card} accessibilityLabel={t('team_mailboxes.note_from', 'Note from {name}, {time}', { name, time })}>
      <SenderAvatar name={name} email={entry.author.email} size={componentSizes.avatarSm} />
      <View style={styles.body}>
        <View style={styles.head}>
          <Text style={styles.name} numberOfLines={1}>{name}</Text>
          <Text style={styles.small}>{time}</Text>
        </View>
        {entry.text === undefined
          ? <ActivityIndicator size="small" color={colors.muted} style={styles.loading} />
          : (
            <Text style={styles.text} selectable>
              {splitTextLinks(entry.text).map((part, i) => (part.url
                ? <Text key={i} style={{ color: c.textLink }} onPress={() => { void openExternalUrl(part.url!); }}>{part.text}</Text>
                : part.text))}
            </Text>
          )}
      </View>
      {onDelete && (
        <Pressable onPress={onDelete} hitSlop={10} style={styles.delete} accessibilityRole="button" accessibilityLabel={t('team_mailboxes.delete', 'Delete note')}>
          <Trash2 size={16} color={colors.muted} />
        </Pressable>
      )}
    </View>
  );
}

function PendingCard({ pending, author, onRetry, onEdit, styles }: {
  pending: PendingNote; author: { name: string; email: string }; onRetry: () => void; onEdit: () => void; styles: Styles;
}) {
  const c = useColors();
  const colors = useNoteColors();
  const t = useLocaleStore((s) => s.t);
  const name = displayName(author);
  const failed = pending.status === 'error';
  // Trying again doesn't help against these two.
  const final = pending.error === 'forbidden' || pending.error === 'overQuota';
  const reason = pending.error === 'overQuota' ? t('team_mailboxes.full', 'This mailbox is full. Ask your admin.')
    : pending.error === 'forbidden' ? t('team_mailboxes.read_only', 'Notes can’t be saved in this mailbox. Ask your admin.')
      : pending.error === 'offline' ? t('team_mailboxes.offline', 'You’re offline. Notes can be written when you’re back online.')
        : t('team_mailboxes.save_failed', 'Couldn’t save the note.');
  return (
    <View style={[styles.card, failed ? { borderColor: c.error } : styles.sending]}>
      <SenderAvatar name={name} email={author.email} size={componentSizes.avatarSm} />
      <View style={styles.body}>
        <View style={styles.head}>
          <Text style={styles.name} numberOfLines={1}>{name}</Text>
          {!failed && <Text style={styles.small}>{t('team_mailboxes.sending', 'Sending…')}</Text>}
        </View>
        <Text style={styles.text}>{pending.text}</Text>
        {failed && (
          <View style={styles.failure} accessibilityRole="alert">
            <Text style={[styles.small, { color: c.error }]}>{reason}</Text>
            <View style={styles.failureActions}>
              {!final && (
                <Pressable onPress={onRetry} hitSlop={8} style={styles.button} accessibilityRole="button">
                  <RotateCcw size={14} color={colors.text} />
                  <Text style={styles.action}>{t('team_mailboxes.retry', 'Retry')}</Text>
                </Pressable>
              )}
              <Pressable onPress={onEdit} hitSlop={8} style={styles.button} accessibilityRole="button">
                <Text style={styles.action}>{t('common.edit', 'Edit')}</Text>
              </Pressable>
            </View>
          </View>
        )}
      </View>
    </View>
  );
}

function TimelineLine({ entry, text, styles, color }: { entry: NoteEntry; text: string; styles: Styles; color: string }) {
  const time = useNoteTime()(entry.at);
  return <Text style={[styles.timeline, { color }]}>{`${text} · ${time}`}</Text>;
}

function makeStyles(note: NoteColors) {
  return StyleSheet.create({
    list: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, gap: spacing.sm },
    teamOnly: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    card: {
      flexDirection: 'row',
      gap: spacing.sm,
      padding: spacing.md,
      borderWidth: 1,
      borderColor: note.border,
      borderRadius: radius.md,
      backgroundColor: note.background,
    },
    sending: { opacity: 0.8 },
    body: { flex: 1, gap: 2 },
    head: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
    name: { ...typography.bodySemibold, color: note.text, flexShrink: 1 },
    small: { ...typography.caption, color: note.muted },
    text: { ...typography.body, color: note.text },
    loading: { alignSelf: 'flex-start' },
    delete: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
    failure: { gap: spacing.sm, marginTop: spacing.xs },
    failureActions: { flexDirection: 'row', gap: spacing.sm },
    button: {
      flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 32, paddingHorizontal: spacing.sm,
      borderWidth: 1, borderColor: note.border, borderRadius: radius.sm,
    },
    action: { ...typography.bodyMedium, color: note.text },
    timeline: { ...typography.caption, textAlign: 'center', paddingVertical: 2 },
  });
}
