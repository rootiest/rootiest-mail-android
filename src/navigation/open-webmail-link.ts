// Opens a link to the webmail (./webmail-link) in the account that has it. A
// link names no account of the app, so the accounts of that webmail are asked,
// the active one first; an account of another server never is.
import { CAPABILITIES } from '../api/types';
import type { JMAPClient } from '../api/jmap-client';
import type { AccountEntry } from '../stores/account-store';
import type { DeepLink } from './linking';
import type { WebmailLink } from './webmail-link';

export type LookupClient = Pick<JMAPClient, 'request' | 'currentSession' | 'getPrimaryAccountId'>;

function originOf(url: string | undefined): string | null {
  return /^https:\/\/[^/?#]+/i.exec(url ?? '')?.[0].toLowerCase() ?? null;
}

/** The accounts a link to `webmailUrl` can belong to, the active one first. */
export function webmailAccounts(
  accounts: readonly AccountEntry[],
  activeAccountId: string | null,
  { webmailUrl, serverUrl }: { webmailUrl: string; serverUrl: string },
): AccountEntry[] {
  const own = accounts.filter((a) => originOf(a.serverUrl) === serverUrl || originOf(a.webmailUrl) === webmailUrl);
  return [...own.filter((a) => a.id === activeAccountId), ...own.filter((a) => a.id !== activeAccountId)];
}

type Item = { method: string; capability: string; id: string; properties: string[] };

const FOLDER_ROLES = ['inbox', 'sent', 'drafts', 'trash', 'archive', 'junk'];

function itemOf(link: DeepLink): Item | null {
  if (link.kind === 'message') return { method: 'Email/get', capability: CAPABILITIES.MAIL, id: link.emailId, properties: ['id', 'threadId'] };
  if (link.kind === 'folder') return { method: 'Mailbox/get', capability: CAPABILITIES.MAIL, id: link.ref, properties: ['id', 'role'] };
  if (link.kind === 'contact') return { method: 'ContactCard/get', capability: CAPABILITIES.CONTACTS, id: link.contactId, properties: ['id'] };
  if (link.kind === 'calendar' && link.eventId) {
    return { method: 'CalendarEvent/get', capability: CAPABILITIES.CALENDARS, id: link.eventId, properties: ['id'] };
  }
  return null;
}

/**
 * The link as the account behind `client` opens it, or null when that account
 * does not have the item. Throws when the server could not say.
 */
export async function findInAccount({ link, jmapAccountId }: WebmailLink, client: LookupClient): Promise<DeepLink | null> {
  const item = itemOf(link);
  if (!item) return link;
  const own = client.getPrimaryAccountId(item.capability);
  const accountId = jmapAccountId ?? own;
  if (accountId !== own && !client.currentSession?.accounts?.[accountId]) return null;
  const shared = accountId === own ? undefined : accountId;
  const byRole = link.kind === 'folder' && FOLDER_ROLES.includes(link.ref);
  // Every account has its own Inbox and the like.
  if (byRole && !shared) return link;

  const res = await client.request(
    [[item.method, { accountId, ids: byRole ? null : [item.id], properties: item.properties }, '0']],
    [CAPABILITIES.CORE, item.capability],
  );
  const [name, body] = res.methodResponses[0] ?? ['error', { type: 'serverFail' }];
  if (name === 'error') {
    if (['accountNotFound', 'accountNotSupportedByMethod', 'forbidden', 'invalidArguments', 'unknownMethod'].includes(body?.type)) return null;
    throw new Error(`${item.method}: ${body?.type}`);
  }
  const found = (body?.list as Array<{ id: string; threadId?: string; role?: string | null }> | undefined)
    ?.find((entry) => (byRole ? entry.role === item.id : entry.id === item.id));
  if (!found) return null;

  // Shared folders and contacts are listed as `<account>:<id>`.
  const listed = shared ? `${shared}:${found.id}` : found.id;
  switch (link.kind) {
    case 'message':
      return { ...link, threadId: found.threadId, ...(shared ? { jmapAccountId: shared } : {}) };
    case 'folder':
      return { ...link, ref: listed };
    case 'contact':
      return { ...link, contactId: listed };
    case 'calendar':
      return { ...link, ...(shared ? { jmapAccountId: shared } : {}) };
    default:
      return link;
  }
}

/** Why a link did not open: no account of that webmail, none has it, or a server could not say. */
export type WebmailLinkProblem = 'no-account' | 'not-found' | 'failed';

export interface WebmailLinkOpener {
  /** webmailAccounts(): where to look, in this order. */
  accounts: readonly { id: string }[];
  activeAccountId: string | null;
  /** The client of an account; null when it could not connect. */
  clientFor: (accountId: string) => Promise<LookupClient | null>;
  /** Make the account the active one, if it is not. */
  enterAccount: (accountId: string) => Promise<boolean>;
  navigate: (link: DeepLink) => Promise<boolean>;
  report: (problem: WebmailLinkProblem) => void;
  /** The app was locked or signed out, or a newer link came: show nothing. */
  cancelled: () => boolean;
  /** Called once, before anything shows: the link is used up. */
  taken: () => void;
}

export async function openWebmailLink(link: WebmailLink, opener: WebmailLinkOpener): Promise<void> {
  const finish = (problem: WebmailLinkProblem) => {
    opener.taken();
    opener.report(problem);
  };
  let unanswered = false;
  for (const { id } of opener.accounts) {
    let found: DeepLink | null = null;
    try {
      if (itemOf(link.link)) {
        const client = await opener.clientFor(id);
        if (!client) throw new Error('Not connected');
        found = await findInAccount(link, client);
      } else {
        found = link.link;
      }
    } catch {
      unanswered = true;
    }
    if (opener.cancelled()) return;
    if (found) {
      opener.taken();
      if (!(await opener.enterAccount(id)) || !(await opener.navigate(found))) opener.report('failed');
      return;
    }
    // Ids are only unique within an account: without the active account's
    // answer, another one's item could be a different one.
    if (unanswered && id === opener.activeAccountId) break;
  }
  if (opener.accounts.length === 0) finish('no-account');
  else finish(unanswered ? 'failed' : 'not-found');
}
