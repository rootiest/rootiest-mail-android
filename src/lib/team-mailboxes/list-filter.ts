/**
 * The list filters of a team mailbox's folders, ported from the webmail's
 * lib/team-mailboxes/list-filter.ts: Open, Assigned to me, Mentions me and
 * With notes. One at a time, kept with the list's other filters
 * (EmailFilters.team) and dropped when the list leaves the team's account.
 *
 * With notes and Mentions me ask about the conversation
 * (someInThreadHaveKeyword): the note may be about a message of the
 * conversation in another folder, such as the team's reply in Sent.
 */

import { DONE_KEYWORD, assignedKeyword } from './keywords';
import { NOTES_KEYWORD, mentionKeyword } from './note-format';

export type TeamListFilterKey = 'open' | 'mine' | 'mentions' | 'notes';
export const TEAM_LIST_FILTERS: readonly TeamListFilterKey[] = ['open', 'mine', 'mentions', 'notes'];

/** The JMAP condition of a filter, for the user whose principal id is `selfId`. */
export function teamFilterCondition(key: TeamListFilterKey, selfId: string): Record<string, unknown> {
  switch (key) {
    case 'open': return { notKeyword: DONE_KEYWORD };
    case 'mine': return { hasKeyword: assignedKeyword(selfId) };
    case 'mentions': return { someInThreadHaveKeyword: mentionKeyword(selfId) };
    case 'notes': return { someInThreadHaveKeyword: NOTES_KEYWORD };
  }
}
