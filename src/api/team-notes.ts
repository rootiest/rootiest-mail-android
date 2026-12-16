// The server side of team notes (lib/team-mailboxes), as the webmail's
// JMAPClient does it (queryTeamNotes and the methods after it). Every call
// goes to the server: notes are never kept on the device, so an offline
// answer would wrongly say "no notes".

import { jmapClient } from './jmap-client';
import { CAPABILITIES, type JMAPMethodCall, type Mailbox, type MailboxRights, type Principal } from './types';
import { JMAPMethodError, assertSetResult, batched, requireMethodResult } from './jmap-result';
import { MAIL_SHARE_CAPABILITY } from './delegation';
import { MAILBOX_PROPERTIES, getEmailChanges, patchKeywordsForEmails } from './email';
import { advertisesBulwarkMetadata, getBulwarkMetadata, patchBulwarkMetadata, setBulwarkMetadata } from './bulwark-metadata';
import { listPrincipals } from './files';
import { getIdentities } from './identity';
import { getMailboxShareWith } from './mailbox-sharing';
import { scopePrincipalListing } from '../lib/directory-scope';
import type { TeamClient } from '../lib/team-mailboxes/client';

const DIRECTORY_TTL_MS = 5 * 60_000;

/** The login the app is connected as, or null without a session. */
export function currentTeamLogin(): string | null {
  const { username, serverUrl, connectedAccountId } = jmapClient;
  return username && serverUrl && connectedAccountId ? `${serverUrl}|${username}|${connectedAccountId}` : null;
}

class AppTeamClient implements TeamClient {
  private readonly username: string;
  private readonly ownId: string;
  private directory: { at: number; listing: ReturnType<typeof listPrincipals> } | null = null;

  constructor(readonly loginId: string) {
    this.ownId = jmapClient.accountId;
    const login = jmapClient.username ?? '';
    // Notes are written as an address; a login name alone isn't one.
    this.username = login.includes('@') ? login : jmapClient.getAccountName(this.ownId) ?? login;
  }

  /**
   * The app has one connection, which follows the account switcher, and
   * account ids repeat between servers: a write that waited through a switch
   * must not land in the other login.
   */
  private mine(): void {
    if (currentTeamLogin() !== this.loginId) {
      throw new JMAPMethodError('accountSwitched', 'Another account is signed in');
    }
  }

  private request(calls: JMAPMethodCall[], using?: string[]) {
    this.mine();
    return jmapClient.request(calls, using);
  }

  getUsername() { return this.username; }
  getAccountId() { return this.ownId; }

  getAccountInfo(accountId: string) {
    if (currentTeamLogin() !== this.loginId) return null;
    const account = jmapClient.currentSession?.accounts?.[accountId];
    return account ? { name: account.name, isReadOnly: account.isReadOnly === true } : null;
  }

  async getIdentities() {
    this.mine();
    return getIdentities();
  }

  async getFolders(accountId: string): Promise<Mailbox[]> {
    const res = await this.request([['Mailbox/get', { accountId, properties: MAILBOX_PROPERTIES }, '0']]);
    return requireMethodResult<{ list?: Mailbox[] }>(res, '0', 'Mailbox/get').list ?? [];
  }

  async getMailboxShareWith(mailboxId: string, accountId: string) {
    this.mine();
    return getMailboxShareWith(mailboxId, accountId) as Promise<Record<string, Partial<MailboxRights>> | null>;
  }

  /**
   * The "Team notes" folder at the root of the group account, unsubscribed
   * (mail programs that show only subscribed folders hide it), then shared
   * like the Inbox so whoever reads the team mailbox reads its notes. A
   * sharing failure doesn't undo the folder.
   */
  async createTeamNotesFolder(accountId: string, name: string, shareWith: Record<string, Partial<MailboxRights>> | null) {
    const res = await this.request([['Mailbox/set', { accountId, create: { notes: { name, isSubscribed: false } } }, '0']]);
    const body = requireMethodResult<SetBody>(res, '0', 'Mailbox/set');
    const id = createdId(body, 'notes');
    if (shareWith && Object.keys(shareWith).length > 0) {
      try {
        const shared = await this.request(
          [['Mailbox/set', { accountId, update: { [id]: { shareWith } } }, '0']],
          [CAPABILITIES.CORE, CAPABILITIES.MAIL, MAIL_SHARE_CAPABILITY],
        );
        assertSetResult(requireMethodResult(shared, '0', 'Mailbox/set'), [id], 'folder');
      } catch (err) {
        console.warn('[team-notes] Could not share the notes folder like the Inbox:', err);
      }
    }
    return id;
  }

  async queryTeamNotes(
    accountId: string,
    filter: Record<string, unknown>,
    options: { limit: number; position?: number; properties: readonly string[] },
  ) {
    const res = await this.request([
      ['Email/query', {
        accountId, filter, sort: [{ property: 'receivedAt', isAscending: false }],
        position: options.position ?? 0, limit: options.limit,
      }, 'q'],
      ['Email/get', {
        accountId, '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' }, properties: [...options.properties],
      }, 'g'],
    ]);
    const query = requireMethodResult<{ ids?: string[] }>(res, 'q', 'Email/query');
    const got = requireMethodResult<{ list?: Array<Record<string, unknown>>; state?: string }>(res, 'g', 'Email/get');
    return { ids: query.ids ?? [], list: got.list ?? [], state: got.state };
  }

  async getTeamNotes(accountId: string, ids: readonly string[], properties: readonly string[], options: { text?: boolean } = {}) {
    const list: Array<Record<string, unknown>> = [];
    let state: string | undefined;
    // No ids still asks once: the answer's state is a baseline for Email/changes.
    const slices = ids.length > 0 ? batched([...ids], jmapClient.getMaxObjectsInGet()) : [[]];
    for (const slice of slices) {
      const res = await this.request([['Email/get', {
        accountId, ids: slice,
        properties: [...properties, ...(options.text ? ['textBody', 'bodyValues'] : [])],
        ...(options.text ? { fetchTextBodyValues: true, maxBodyValueBytes: 65536 } : {}),
      }, '0']]);
      const body = requireMethodResult<{ list?: Array<Record<string, unknown>>; state?: string }>(res, '0', 'Email/get');
      list.push(...(body.list ?? []));
      // The first answer's: a change between two slices is then read again.
      state ??= body.state;
    }
    return { list, state };
  }

  async createTeamNote(accountId: string, email: Record<string, unknown>) {
    const res = await this.request([['Email/set', { accountId, create: { note: email } }, '0']]);
    return { id: createdId(requireMethodResult<SetBody>(res, '0', 'Email/set'), 'note') };
  }

  /** For good, never to Trash. */
  async destroyTeamNote(accountId: string, id: string) {
    const res = await this.request([['Email/set', { accountId, destroy: [id] }, '0']]);
    assertSetResult(requireMethodResult(res, '0', 'Email/set'), [id], 'note');
  }

  async getEmailChanges(since: string, accountId: string, maxChanges: number) {
    this.mine();
    return getEmailChanges(since, maxChanges, accountId);
  }

  async updateKeywords(ids: string[], patch: Record<string, boolean | null>, accountId: string) {
    this.mine();
    await patchKeywordsForEmails(ids, patch, accountId);
  }

  /**
   * Whether the server keeps it at all, also while a failed read pauses it:
   * "no" makes the store write who is in the team as notes instead.
   */
  supportsBulwarkMetadata(accountId: string) {
    return currentTeamLogin() === this.loginId && advertisesBulwarkMetadata(accountId);
  }

  async getBulwarkMetadata(accountId: string) {
    this.mine();
    return getBulwarkMetadata(accountId);
  }

  async setBulwarkMetadata(accountId: string, key: string, value: unknown) {
    this.mine();
    await setBulwarkMetadata(accountId, key, value);
  }

  supportsPrivateMetadata() {
    return currentTeamLogin() === this.loginId && advertisesBulwarkMetadata(this.ownId, jmapClient, 'private');
  }

  async getPrivateMetadata() {
    this.mine();
    return getBulwarkMetadata(this.ownId, jmapClient, 'private');
  }

  async setPrivateMetadata(key: string, value: unknown) {
    this.mine();
    await patchBulwarkMetadata(this.ownId, [{ key, value }], jmapClient, 'private');
  }

  async getThreadEmailIds(threadId: string, accountId: string) {
    const res = await this.request([['Thread/get', { accountId, ids: [threadId] }, '0']]);
    return requireMethodResult<{ list?: Array<{ emailIds?: string[] }> }>(res, '0', 'Thread/get').list?.[0]?.emailIds ?? [];
  }

  supportsPrincipals() {
    return currentTeamLogin() === this.loginId && jmapClient.hasCapability(CAPABILITIES.PRINCIPALS);
  }

  async listDirectory() {
    this.mine();
    if (!this.directory || Date.now() - this.directory.at > DIRECTORY_TTL_MS) {
      const listing = listPrincipals();
      this.directory = { at: Date.now(), listing };
      // A failed listing isn't kept.
      void listing.then((l) => l.status !== 'error', () => false).then((keep) => {
        if (!keep && this.directory?.listing === listing) this.directory = null;
      });
    }
    return this.directory.listing;
  }

  async getPeople(ids: readonly string[]): Promise<Principal[]> {
    const res = await this.request([['Principal/get', {
      accountId: this.ownId, ids: [...ids], properties: ['id', 'type', 'name', 'description', 'email'],
    }, '0']], [CAPABILITIES.CORE, CAPABILITIES.PRINCIPALS]);
    const list = requireMethodResult<{ list?: Principal[] }>(res, '0', 'Principal/get').list ?? [];
    return (await scopePrincipalListing({ principals: list, status: 'ok' })).principals;
  }
}

interface SetBody {
  created?: Record<string, { id: string }> | null;
  notCreated?: Record<string, { type?: string; description?: string }> | null;
}

/** The id of what was made, or the server's reason it wasn't (`forbidden`, `overQuota`, …). */
function createdId(body: SetBody, key: string): string {
  const id = body.created?.[key]?.id;
  if (id) return id;
  const refused = body.notCreated?.[key];
  throw new JMAPMethodError(refused?.type ?? 'serverFail', refused?.description);
}

const clients = new Map<string, AppTeamClient>();

/** The client of the login signed in now; the same one each time that login is back. */
export function currentTeamClient(): TeamClient | null {
  const login = currentTeamLogin();
  if (!login) return null;
  let client = clients.get(login);
  if (!client) clients.set(login, (client = new AppTeamClient(login)));
  return client;
}

/** Forget every login's client (signing out, tests). */
export function resetTeamClients(): void {
  clients.clear();
}
