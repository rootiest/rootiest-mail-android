/**
 * Mentions of the user in team notes while the app is open, wherever in it
 * the user is. What the webmail's lib/team-mailboxes/mention-watcher.ts does,
 * asked another way: a note carries a keyword per person it mentions, so one
 * query per change finds the user's, and no changes have to be followed.
 *
 * While the app is closed or in the background the native push handling asks
 * the same question (BulwarkNativePushFetcher.notifyMentions). What is there
 * when the app comes to the front was its business, and nothing is looked at
 * here while the app is away: nobody would see the toast.
 */

import { onStateChangeType } from '../state-change-bus';
import type { TeamClient } from './client';
import { NOTE_KEYWORD } from './hidden-folders';
import { NOTE_INDEX_PROPERTIES, isOwnNote, mentionKeyword, parseNote, type NoteEntry } from './note-format';
import type { TeamRef } from './team';

export interface MentionTeam {
  ref: TeamRef;
  client: TeamClient;
}

/** A note older than this is no news. MENTION_MAX_AGE_MS in BulwarkNativePushFetcher. */
export const MENTION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const LIMIT = 20;

/** Names a note in what was told: by Message-ID, as Undo brings a note back with a new id. Kept the same in BulwarkNativePushFetcher. */
export function mentionToldKey(note: Pick<NoteEntry, 'id' | 'messageId'>): string {
  return `note:${note.messageId ?? note.id}`;
}

/** The user's mentions of the last day in one team, newest first. */
export async function recentMentions({ ref, client }: MentionTeam, now = Date.now()): Promise<NoteEntry[]> {
  const self = client.getAccountId().toLowerCase();
  const { list } = await client.queryTeamNotes(ref.accountId, {
    operator: 'AND',
    conditions: [
      { hasKeyword: NOTE_KEYWORD },
      { hasKeyword: mentionKeyword(self) },
      { after: new Date(now - MENTION_MAX_AGE_MS).toISOString() },
    ],
  }, { limit: LIMIT, properties: NOTE_INDEX_PROPERTIES });
  return list.map(parseNote).filter((note): note is NoteEntry =>
    !!note && note.kind === 'note' && note.mentions.includes(self) && !isOwnNote(note, client.getUsername()));
}

export interface MentionWatch {
  /** The app came back to the front: what came meanwhile isn't news here. */
  restart: () => void;
  stop: () => void;
  /** For tests: every check asked for so far is done. */
  settled: () => Promise<void>;
}

/**
 * Watches these teams until stopped. `onMention` gets each new mention once;
 * while `isAway` says so, nothing is looked at.
 */
export function watchMentions(
  teams: readonly MentionTeam[],
  onMention: (team: MentionTeam, note: NoteEntry) => void,
  isAway: () => boolean = () => false,
): MentionWatch {
  let stopped = false;
  // Null until the first look, which tells nothing.
  const watches = teams.map((team) => ({ team, told: null as Set<string> | null, queue: Promise.resolve() }));

  const check = (watch: (typeof watches)[number]) => {
    watch.queue = watch.queue.then(async () => {
      if (stopped || isAway()) return;
      const notes = await recentMentions(watch.team);
      if (stopped || isAway()) return;
      const known = watch.told;
      const fresh = known ? notes.filter((n) => !known.has(mentionToldKey(n))) : [];
      watch.told = new Set([...(known ?? []), ...notes.map(mentionToldKey)]);
      for (const note of fresh.reverse()) onMention(watch.team, note);
    }).catch((error) => console.warn('[team-notes] Looking for mentions failed:', error));
  };

  watches.forEach(check);
  const unsubscribe = onStateChangeType('Email', (accountId) => {
    for (const watch of watches) if (watch.team.ref.accountId === accountId) check(watch);
  });
  return {
    restart: () => {
      for (const watch of watches) {
        watch.queue = watch.queue.then(() => { watch.told = null; });
        check(watch);
      }
    },
    stop: () => {
      stopped = true;
      unsubscribe();
    },
    settled: async () => { await Promise.all(watches.map((w) => w.queue)); },
  };
}

export interface NoteMessage {
  id: string;
  mailboxIds: string[];
}

function toNoteMessage(raw: Record<string, unknown> | undefined): NoteMessage | undefined {
  if (typeof raw?.id !== 'string') return undefined;
  return { id: raw.id, mailboxIds: Object.keys((raw.mailboxIds ?? {}) as Record<string, boolean>) };
}

/** The message a note is about, in the team's account. */
export async function messageOfNote({ ref, client }: MentionTeam, note: NoteEntry): Promise<NoteMessage | undefined> {
  const own = `jmap:${ref.accountId}/`;
  if (note.key.startsWith(own)) {
    const { list } = await client.getTeamNotes(ref.accountId, [note.key.slice(own.length)], ['id', 'mailboxIds']);
    return toNoteMessage(list[0]);
  }
  if (!note.threadId) return undefined;
  // Header queries find nothing on Stalwart: the note's thread says where it is.
  const ids = await client.getThreadEmailIds(note.threadId, ref.accountId);
  if (ids.length === 0) return undefined;
  const { list } = await client.getTeamNotes(ref.accountId, ids, ['id', 'messageId', 'mailboxIds']);
  const match = list.find((raw) => Array.isArray(raw.messageId)
    && raw.messageId.some((value) => typeof value === 'string' && value.replace(/^\s*<|>\s*$/g, '') === note.key));
  return toNoteMessage(match ?? list.find((raw) => raw.id === ids[ids.length - 1]));
}
