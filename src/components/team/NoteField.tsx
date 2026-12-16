import React from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { RotateCcw, Send, StickyNote } from '../icons';
import Button from '../Button';
import SenderAvatar from '../SenderAvatar';
import { radius, spacing, typography, type ThemePalette } from '../../theme/tokens';
import { useColors } from '../../theme/colors';
import { useLocaleStore } from '../../stores/locale-store';
import { writeNote } from '../../stores/team-mailbox-store';
import { insertMention, mentionCandidates, mentionQueryAt, mentionsIn, type MentionCandidate, type PickedMention } from '../../lib/team-mailboxes/mentions';
import { noteKeyFor, noteLength } from '../../lib/team-mailboxes/note-format';
import type { TeamPerson } from '../../lib/team-mailboxes/names';
import { useDirectoryPeople, useTeamPeople } from './use-team';
import { useAssignment } from './use-assignment';
import type { TeamConversation } from './use-team-conversation';
import { useNoteColors, type NoteColors } from './note-colors';

/** The counter shows up when this few characters are left. */
const SHOW_COUNT_BELOW = 200;
/** Fewer than the webmail's 8: the keyboard takes half the screen. */
const MENTION_LIMIT = 5;

interface Props {
  conversation: TeamConversation;
  text: string;
  onChangeText: (text: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
}

const asCandidates = (people: readonly TeamPerson[]): MentionCandidate[] =>
  people.filter((p) => !!p.id).map((p) => ({ id: p.id as string, name: p.name, email: p.email }));

/**
 * Where a team note is written, above the reply: a button until it is
 * wanted, so a note and a reply aren't two like fields side by side, and then
 * a field the colour of the notes. Or the sentence that says why there is
 * none, or that the notes didn't load.
 */
export function NoteArea({ conversation, text, onChangeText, onFocus, onBlur }: Props) {
  const c = useColors();
  const note = useNoteColors();
  const styles = React.useMemo(() => makeStyles(c, note), [c, note]);
  const t = useLocaleStore((s) => s.t);
  const [opened, setOpened] = React.useState(false);
  const { notes, loadFailed, offline, readOnly, retry, team, target } = conversation;
  const open = opened || text.length > 0;

  let body: React.ReactNode = null;
  if (readOnly) {
    // Reading only: one sentence where there are notes, nothing elsewhere.
    body = notes.some((n) => n.kind === 'note')
      ? <Text style={styles.info}>{t('team_mailboxes.read_only_member', 'You can read notes here but not write them.')}</Text>
      : null;
  } else if (offline) {
    body = <Text style={styles.info}>{t('team_mailboxes.offline', 'You’re offline. Notes can be written when you’re back online.')}</Text>;
  } else if (team.status === 'ready' && target) {
    body = open
      ? <NoteField conversation={conversation} text={text} onChangeText={onChangeText} onClose={() => setOpened(false)} autoFocus={opened} onFocus={onFocus} onBlur={onBlur} styles={styles} />
      : (
        <Pressable onPress={() => setOpened(true)} style={styles.openButton} accessibilityRole="button">
          <StickyNote size={16} color={note.text} />
          <Text style={styles.openText}>{t('team_mailboxes.add_note', 'Add note')}</Text>
        </Pressable>
      );
  }
  if (!body && !loadFailed) return null;
  return (
    <View style={styles.area}>
      {loadFailed && (
        <View style={styles.failed} accessibilityRole="alert">
          <Text style={styles.info}>{t('team_mailboxes.load_failed', 'Notes couldn’t be loaded.')}</Text>
          <Pressable onPress={retry} hitSlop={10} style={styles.retry} accessibilityRole="button">
            <RotateCcw size={14} color={c.text} />
            <Text style={styles.retryText}>{t('team_mailboxes.retry', 'Retry')}</Text>
          </Pressable>
        </View>
      )}
      {body}
    </View>
  );
}

function NoteField({ conversation, text, onChangeText, onClose, autoFocus, onFocus, onBlur, styles }: Props & {
  onClose: () => void; autoFocus: boolean; styles: ReturnType<typeof makeStyles>;
}) {
  const c = useColors();
  const note = useNoteColors();
  const t = useLocaleStore((s) => s.t);
  const { context, target } = conversation;
  const { assignMentioned } = useAssignment(context, target);
  const people = useTeamPeople(context);
  const directory = useDirectoryPeople(context, text.includes('@'));
  const team = React.useMemo(() => asCandidates(people.people), [people]);
  const more = React.useMemo(() => asCandidates(directory), [directory]);
  const [caret, setCaret] = React.useState(text.length);
  // Put after a picked name once, then the field keeps its own caret.
  const [selection, setSelection] = React.useState<{ start: number; end: number } | undefined>();
  const [picked, setPicked] = React.useState<PickedMention[]>([]);
  // The @ a person was picked for: typing on after the name opens no list.
  const [doneAt, setDoneAt] = React.useState<number | null>(null);

  const at = mentionQueryAt(text, caret);
  const candidates = React.useMemo(() => {
    if (!at || at.start === doneAt) return [];
    const first = mentionCandidates(team, at.query, people.selfId, MENTION_LIMIT);
    const known = new Set(first.map((p) => p.id.toLowerCase()));
    return [...first, ...mentionCandidates(more.filter((p) => !known.has(p.id.toLowerCase())), at.query, people.selfId, MENTION_LIMIT - first.length)];
  }, [at?.start, at?.query, doneAt, team, more, people.selfId]);

  const pick = (person: MentionCandidate) => {
    if (!at) return;
    const out = insertMention(text, at, person);
    setPicked((list) => [...list.filter((p) => p.id !== out.picked.id), out.picked]);
    setDoneAt(at.start);
    setCaret(out.caret);
    setSelection({ start: out.caret, end: out.caret });
    onChangeText(out.text);
  };

  const clear = () => {
    onChangeText('');
    setPicked([]);
    setDoneAt(null);
    setCaret(0);
    onClose();
  };

  const trimmed = text.trim();
  const { left, over } = noteLength(trimmed);
  const send = () => {
    if (!trimmed || over > 0 || !target) return;
    // Only people still named in the text, and only people of the team.
    const mentions = mentionsIn(trimmed, picked, new Set([...team, ...more].map((p) => p.id.toLowerCase())));
    const { accountId, key } = context.ref;
    void writeNote(key, {
      emailId: target.id, key: noteKeyFor(target, accountId), threadId: target.threadId ?? null, subject: target.subject,
    }, { text: trimmed, mentions });
    // Whoever is mentioned gets the message too, as in the webmail.
    if (mentions.length > 0) {
      const named = Object.fromEntries([...more, ...team]
        .filter((p) => mentions.includes(p.id.toLowerCase()))
        .map((p) => [p.id.toLowerCase(), { name: p.name, email: p.email }]));
      assignMentioned(mentions, named);
    }
    clear();
  };

  return (
    <View style={styles.field}>
      {candidates.length > 0 && (
        <View accessibilityLabel={t('team_mailboxes.mention_list', 'People in this team')}>
          {candidates.map((p) => (
            <Pressable key={p.id} onPress={() => pick(p)} style={({ pressed }) => [styles.person, pressed && styles.pressed]} accessibilityRole="button">
              <SenderAvatar name={p.name || p.email} email={p.email} size={24} />
              <Text style={styles.personName} numberOfLines={1}>{p.name || p.email}</Text>
              {!!p.name && p.email !== p.name && <Text style={styles.personEmail} numberOfLines={1}>{p.email}</Text>}
            </Pressable>
          ))}
        </View>
      )}
      <TextInput
        disableFullscreenUI
        accessibilityLabel={t('team_mailboxes.field_label', 'Note')}
        value={text}
        onChangeText={(next) => {
          // The @ a name was picked for is gone: another one there counts again.
          if (doneAt !== null && next[doneAt] !== '@') setDoneAt(null);
          onChangeText(next);
        }}
        selection={selection}
        onSelectionChange={(e) => {
          setCaret(e.nativeEvent.selection.end);
          if (selection) setSelection(undefined);
        }}
        placeholder={t('team_mailboxes.placeholder', 'Note for your team, @ to mention')}
        placeholderTextColor={note.muted}
        style={styles.input}
        multiline
        autoFocus={autoFocus}
        onFocus={onFocus}
        onBlur={onBlur}
      />
      <View style={styles.actions}>
        <Text style={[styles.count, over > 0 && { color: c.error }]}>
          {over > 0
            ? t('team_mailboxes.too_long', '{count, plural, one {Too long by # character} other {Too long by # characters}}', { count: over })
            : left < SHOW_COUNT_BELOW
              ? t('team_mailboxes.chars_left', '{count, plural, one {# character left} other {# characters left}}', { count: left })
              : ''}
        </Text>
        <Button variant="ghost" size="sm" onPress={clear}>{t('common.cancel', 'Cancel')}</Button>
        <Button size="sm" onPress={send} disabled={!trimmed || over > 0} icon={<Send size={14} color={c.primaryForeground} />}>
          {t('team_mailboxes.add_note', 'Add note')}
        </Button>
      </View>
    </View>
  );
}

function makeStyles(c: ThemePalette, note: NoteColors) {
  return StyleSheet.create({
    area: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm, gap: spacing.sm },
    info: { ...typography.caption, color: c.textMuted, flexShrink: 1 },
    failed: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    retry: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    retryText: { ...typography.bodyMedium, color: c.text },
    openButton: {
      flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, minHeight: 40, paddingHorizontal: spacing.md,
      borderWidth: 1, borderColor: note.border, borderRadius: radius.md, backgroundColor: note.background,
    },
    openText: { ...typography.bodyMedium, color: note.text },
    field: {
      borderWidth: 1, borderColor: note.border, borderRadius: radius.md, backgroundColor: note.background,
      padding: spacing.sm, gap: spacing.sm,
    },
    input: {
      ...typography.body, color: note.text, minHeight: 60, maxHeight: 160,
      paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, textAlignVertical: 'top',
    },
    actions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: spacing.sm },
    count: { ...typography.caption, color: note.muted, flex: 1 },
    person: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.sm, borderRadius: radius.sm },
    pressed: { opacity: 0.6 },
    personName: { ...typography.bodyMedium, color: note.text, flexShrink: 0, maxWidth: '55%' },
    personEmail: { ...typography.caption, color: note.muted, flex: 1 },
  });
}
