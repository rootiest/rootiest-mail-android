import React from 'react';
import type { NoteEntry } from '../../lib/team-mailboxes/note-format';
import { noteKeyFor } from '../../lib/team-mailboxes/note-format';
import { conversationKeys, notesByMessage, oldestFirst, teamTarget, type TeamMessage } from '../../lib/team-mailboxes/conversation';
import { useNetworkStore } from '../../stores/network-store';
import {
  conversationKeyOf, loadConversation, markConversationSeen, notesOf, pendingOf, reloadTeam, repairOriginalKeywords, retryConversation,
  useTeamMailboxStore, type PendingNote, type TeamState,
} from '../../stores/team-mailbox-store';
import { maySetTeamKeywords, useTeam, type TeamContext } from './use-team';
import { useEmailStore } from '../../stores/email-store';

export interface TeamConversation {
  context: TeamContext;
  team: TeamState;
  /** Notes and timeline entries by the message they follow. */
  byMessage: Map<string, NoteEntry[]>;
  notes: NoteEntry[];
  /** Being sent or not saved; shown after the newest message. */
  pending: PendingNote[];
  /** The message notes and assignment are about, once its Message-ID is here. */
  target: TeamMessage | undefined;
  newestId: string | undefined;
  loadFailed: boolean;
  offline: boolean;
  readOnly: boolean;
  retry: () => void;
}

/**
 * Everything the team sees on one page of the reader; null outside a team
 * mailbox. Only the `active` page asks the server.
 */
export function useTeamConversation(
  accountId: string | undefined,
  messages: readonly TeamMessage[],
  active: boolean,
): TeamConversation | null {
  const context = useTeam(accountId, active);
  const key = context?.ref.key ?? '';
  const team = useTeamMailboxStore((s) => (key ? s.teams[key] : undefined));
  const online = useNetworkStore((s) => s.online);

  // The caller's list is a new one on every render; its content decides.
  const signature = messages.map((m) => `${m.id}:${m.messageId === undefined ? '' : 1}:${m.threadId ?? ''}`).join(',');
  const ordered = React.useMemo(() => oldestFirst(messages), [signature]);
  const { keys, threadIds } = React.useMemo(() => conversationKeys(ordered, accountId ?? ''), [ordered, accountId]);
  const convKey = conversationKeyOf(keys, threadIds);
  const convStatus = team?.conversations[convKey];
  // Every message's Message-ID is needed to look older notes up by it, and
  // the headers of a conversation don't carry it; the thread id does as well.
  const ready = active && team?.status === 'ready' && keys.length > 0;

  React.useEffect(() => {
    if (ready) void loadConversation(key, ordered, keys);
  }, [ready, key, convKey]);

  // The keywords the webmail's filters read follow the notes, where the
  // message's own key is known and the user may change it.
  React.useEffect(() => {
    if (!ready || convStatus !== 'ready' || !context || !team?.canWrite) return;
    const { mailboxes } = useEmailStore.getState();
    const known = messages.filter((m) => m.messageId !== undefined && maySetTeamKeywords(mailboxes, context, m.mailboxIds));
    void repairOriginalKeywords(key, known.map((m) => ({ id: m.id, key: noteKeyFor(m, context.ref.accountId), keywords: m.keywords })));
  }, [ready, convStatus, team?.canWrite, key, convKey]);

  // On screen: its notes count as seen (the dot on the list row goes).
  const newestNote = active && team
    ? notesOf(team, keys, threadIds).reduce((max, n) => (n.kind === 'note' ? Math.max(max, n.at) : max), 0)
    : 0;
  React.useEffect(() => {
    if (key && newestNote > 0) markConversationSeen(key, threadIds);
  }, [key, newestNote, convKey]);

  const retry = React.useCallback(() => {
    if (useTeamMailboxStore.getState().teams[key]?.status === 'ready') void retryConversation(key, ordered, keys);
    else void reloadTeam(key);
  }, [key, ordered, keys]);

  // Back online: what couldn't load because of it loads now.
  const waiting = team?.status === 'offline' || convStatus === 'offline';
  React.useEffect(() => {
    if (active && online && waiting) retry();
  }, [active, online, waiting, retry]);

  const version = team?.version;
  const shown = React.useMemo(() => {
    const notes = team ? notesOf(team, keys, threadIds).filter((n) => n.kind !== 'member') : [];
    return { notes, pending: team ? pendingOf(team, keys) : [], byMessage: notesByMessage(ordered, notes) };
  }, [version, key, ordered, keys, threadIds]);

  if (!context || !team) return null;
  const newest = teamTarget(messages);
  return {
    context, team, ...shown,
    target: newest?.messageId !== undefined ? newest : undefined,
    newestId: ordered[ordered.length - 1]?.id,
    loadFailed: team.status === 'error' || convStatus === 'error',
    offline: !online || waiting,
    readOnly: team.canWrite === false || context.client.getAccountInfo(context.ref.accountId)?.isReadOnly === true,
    retry,
  };
}
