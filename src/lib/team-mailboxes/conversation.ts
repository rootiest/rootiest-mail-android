/**
 * Where a conversation's team notes go and how they read, without React:
 * ported from the webmail's components/team-mailboxes/{team-conversation,
 * note-cards,use-team}.tsx.
 */

import type { Email } from '../../api/types';
import { intlLocale } from '../intl-locale';
import { noteKeyFor, type NoteEntry } from './note-format';

export type TeamMessage = Pick<Email, 'id' | 'messageId' | 'threadId' | 'subject' | 'receivedAt' | 'keywords' | 'mailboxIds'>;

const timeOf = (message: Pick<Email, 'receivedAt'>) => Date.parse(message.receivedAt ?? '') || 0;

export function oldestFirst<T extends Pick<Email, 'receivedAt'>>(messages: readonly T[]): T[] {
  return [...messages].sort((a, b) => timeOf(a) - timeOf(b));
}

/**
 * The message the assignees, Done and a new note are about: the newest one
 * that isn't a draft, as in the webmail.
 */
export function teamTarget<T extends Pick<Email, 'receivedAt' | 'keywords'>>(messages: readonly T[]): T | undefined {
  return oldestFirst(messages).filter((m) => !m.keywords?.$draft).pop();
}

/**
 * The keys and thread ids notes of these messages are filed under. A row
 * without its Message-ID yet gives no key: the one made up from its id would
 * name another message than the notes do.
 */
export function conversationKeys(
  messages: ReadonlyArray<Pick<Email, 'id' | 'messageId' | 'threadId'>>,
  accountId: string,
): { keys: string[]; threadIds: string[] } {
  return {
    keys: [...new Set(messages.filter((m) => m.messageId !== undefined).map((m) => noteKeyFor(m, accountId)))],
    threadIds: [...new Set(messages.map((m) => m.threadId).filter((t): t is string => !!t))],
  };
}

/**
 * Notes by the message they follow: the last one that arrived before the
 * note. Notes older than the first message go after that one.
 */
export function notesByMessage(
  messages: ReadonlyArray<Pick<Email, 'id' | 'receivedAt'>>,
  notes: readonly NoteEntry[],
): Map<string, NoteEntry[]> {
  const ordered = oldestFirst(messages);
  const out = new Map<string, NoteEntry[]>();
  if (ordered.length === 0) return out;
  for (const note of notes) {
    let after = ordered[0].id;
    for (const m of ordered) if (timeOf(m) <= note.at) after = m.id;
    const list = out.get(after);
    if (list) list.push(note);
    else out.set(after, [note]);
  }
  return out;
}

/** A person's name as notes show it: the name, else the address's local part. */
export function displayName(author: { name?: string; email: string }): string {
  return author.name?.trim() || author.email.split('@')[0];
}

/** "14:02" today, else "20 Nov, 14:02" (with the year when it isn't this year). */
export function noteTime(at: number, locale: string | undefined, hour12: boolean, now = Date.now()): string {
  const date = new Date(at);
  const today = new Date(now);
  const tag = intlLocale(locale);
  const time = date.toLocaleTimeString(tag, { hour: '2-digit', minute: '2-digit', hour12 });
  if (date.toDateString() === today.toDateString()) return time;
  const day = date.toLocaleDateString(tag, {
    day: 'numeric', month: 'short', ...(date.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}),
  });
  return `${day}, ${time}`;
}

type Translate = (key: string, fallback?: string, params?: Record<string, string | number>) => string;

/** A timeline entry as one line: "Linus assigned this to Josh". */
export function timelineText(note: NoteEntry, nameOf: (principalId: string) => string | null, t: Translate): string {
  const name = displayName(note.author);
  const about = note.mentions[0];
  const assignee = about ? nameOf(about) : null;
  const someone = assignee ?? t('team_mailboxes.someone', 'a team member');
  // Entries written before the webmail's 1.22 carry no id, then the name decides.
  const self = !!about && (note.author.id ? note.author.id.toLowerCase() === about.toLowerCase() : assignee === name);
  switch (note.kind) {
    case 'assigned':
      return self
        ? t('team_mailboxes.timeline_took', '{name} took this', { name })
        : t('team_mailboxes.timeline_assigned', '{name} assigned this to {assignee}', { name, assignee: someone });
    case 'unassigned':
      if (!about) return t('team_mailboxes.timeline_unassigned', '{name} unassigned this', { name });
      return self
        ? t('team_mailboxes.timeline_left', '{name} is no longer on this', { name })
        : t('team_mailboxes.timeline_unassigned_person', '{name} took {assignee} off this', { name, assignee: someone });
    case 'done':
      return t('team_mailboxes.timeline_done', '{name} marked this done', { name });
    default:
      return t('team_mailboxes.timeline_reopened', '{name} reopened this', { name });
  }
}
