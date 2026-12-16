import type { Identity, Mailbox, MailboxRights, Principal } from '../../api/types';

/**
 * What the team notes store needs from the server, for one login. The app's
 * own is api/team-notes.ts; tests bring a fake server.
 */
export interface TeamClient {
  /** The login: server and user. */
  readonly loginId: string;
  getUsername(): string;
  /** The user's own account id, which is also their principal id. */
  getAccountId(): string;
  getAccountInfo(accountId: string): { name: string; isReadOnly: boolean } | null;
  getIdentities(): Promise<Identity[]>;
  /** Every folder of the group account, the notes folder included, with raw ids. */
  getFolders(accountId: string): Promise<Mailbox[]>;
  getMailboxShareWith(mailboxId: string, accountId: string): Promise<Record<string, Partial<MailboxRights>> | null>;
  createTeamNotesFolder(accountId: string, name: string, shareWith: Record<string, Partial<MailboxRights>> | null): Promise<string>;
  queryTeamNotes(
    accountId: string,
    filter: Record<string, unknown>,
    options: { limit: number; position?: number; properties: readonly string[] },
  ): Promise<{ ids: string[]; list: Array<Record<string, unknown>>; state?: string }>;
  getTeamNotes(
    accountId: string,
    ids: readonly string[],
    properties: readonly string[],
    options?: { text?: boolean },
  ): Promise<{ list: Array<Record<string, unknown>>; state?: string }>;
  createTeamNote(accountId: string, email: Record<string, unknown>): Promise<{ id: string }>;
  destroyTeamNote(accountId: string, id: string): Promise<void>;
  /** Null when the server can't say what changed. */
  getEmailChanges(since: string, accountId: string, maxChanges: number): Promise<{
    newState: string; hasMoreChanges: boolean; created: string[]; updated: string[]; destroyed: string[];
  } | null>;
  /** Sets (true) or removes (null) keywords, by name. */
  updateKeywords(ids: string[], patch: Record<string, boolean | null>, accountId: string): Promise<void>;
  supportsBulwarkMetadata(accountId: string): boolean;
  getBulwarkMetadata(accountId: string): Promise<Record<string, unknown> | null>;
  setBulwarkMetadata(accountId: string, key: string, value: unknown): Promise<void>;
  /** The user's own entries, on their own Inbox: nobody else reads them. */
  supportsPrivateMetadata(): boolean;
  getPrivateMetadata(): Promise<Record<string, unknown> | null>;
  setPrivateMetadata(key: string, value: unknown): Promise<void>;
  /** The messages of a conversation, oldest first. */
  getThreadEmailIds(threadId: string, accountId: string): Promise<string[]>;
  supportsPrincipals(): boolean;
  /** The directory as the organisation lets the user see it. */
  listDirectory(): Promise<{ principals: Principal[]; status: string }>;
  /** These people, without those the organisation's directory rules hide. */
  getPeople(ids: readonly string[]): Promise<Principal[]>;
}
