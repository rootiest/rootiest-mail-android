/**
 * Ported from the webmail's lib/team-mailboxes/hidden-folders.ts.
 *
 * The "Team notes" folder of a team mailbox (a Stalwart group account) holds
 * one small message per note (lib/team-mailboxes/note-format.ts). It is part
 * of the mailbox, so export includes it and IMAP clients see it, but the
 * app itself never lists, counts, searches or offers it anywhere.
 *
 * The rule lives here, once:
 * - a folder is hidden when it sits at the root of an account other than the
 *   login's own, has no role, and is named "Team notes";
 * - folder lists leave it out where they are read (api/email.ts and the
 *   other Mailbox/get readers), which covers every list, picker and count;
 * - queries without a folder (search, "All folders") add `withoutNotes`, so
 *   its messages never show up in results.
 *
 * The name is the marker on purpose: the folder must be found by any member,
 * on any server version, without metadata. A folder somebody made by hand
 * with that exact name in a shared account is hidden too.
 */

export const TEAM_NOTES_FOLDER_NAME = 'Team notes';

/** Every note message carries it (and `$seen`). */
export const NOTE_KEYWORD = '$bulwark-note';

interface RawFolder {
  name?: string | null;
  parentId?: string | null;
  role?: string | null;
}

/** Whether this raw JMAP mailbox is a team notes folder, kept out of sight. */
export function isTeamNotesFolder(folder: RawFolder, isOwnAccount: boolean): boolean {
  if (isOwnAccount) return false;
  if (folder.parentId) return false;
  if (folder.role) return false;
  return folder.name === TEAM_NOTES_FOLDER_NAME;
}

/**
 * The same rule for folders already mapped into the store's shape, for lists
 * kept on the device, which an older version may have written with the folder
 * in it.
 */
export function withoutHiddenFolders<T extends RawFolder & { isShared?: boolean }>(folders: readonly T[]): T[] {
  return folders.filter((folder) => !isTeamNotesFolder(folder, !folder.isShared));
}

/**
 * `filter` without notes, for a query in a shared account that names no
 * folder (search, "All folders"). By keyword, which every note carries.
 */
export function withoutNotes(filter?: Record<string, unknown>): Record<string, unknown> {
  const clause = { notKeyword: NOTE_KEYWORD };
  if (!filter || Object.keys(filter).length === 0) return clause;
  if (filter.operator === 'AND' && Array.isArray(filter.conditions)) {
    return { operator: 'AND', conditions: [...filter.conditions, clause] };
  }
  return { operator: 'AND', conditions: [filter, clause] };
}
