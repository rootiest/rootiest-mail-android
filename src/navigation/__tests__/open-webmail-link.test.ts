import { describe, expect, it, vi } from 'vitest';

vi.mock('expo-localization', () => ({ getLocales: () => [] }));

import type { AccountEntry } from '../../stores/account-store';
import { findInAccount, openWebmailLink, webmailAccounts, type LookupClient, type WebmailLinkOpener } from '../open-webmail-link';
import { parseWebmailLink } from '../webmail-link';

const HOST = 'https://webmail.example.org';
const LINKS = { webmailUrl: HOST, serverUrl: 'https://mail.example.org' };
const linkTo = (address: string) => {
  const parsed = parseWebmailLink(HOST + address, HOST);
  if (parsed?.kind !== 'open') throw new Error(address);
  return parsed.link;
};

type Items = Record<string, Array<{ id: string; threadId?: string; role?: string }>>;

/** An account `own` that also reaches `shared`; `items` by `<account>/<method>`. */
function clientWith(own: string, items: Items, shared: string[] = []) {
  const request = vi.fn(async ([[method, args]]: [string, { accountId: string; ids: string[] | null }, string][]) => {
    const list = (items[`${args.accountId}/${method}`] ?? []).filter((item) => !args.ids || args.ids.includes(item.id));
    return { methodResponses: [[method, { list }, '0']] };
  });
  const accounts = Object.fromEntries([own, ...shared].map((id) => [id, {}]));
  return { request, currentSession: { accounts }, getPrimaryAccountId: () => own } as unknown as LookupClient & { request: typeof request };
}

const account = (id: string, serverUrl: string, webmailUrl?: string) => ({ id, serverUrl, webmailUrl }) as AccountEntry;

describe('webmailAccounts', () => {
  const own = account('own', 'https://mail.example.org/');
  const paired = account('paired', 'https://jmap.example.org', HOST);
  const other = account('other', 'https://mail.elsewhere.test');
  const lookalike = account('lookalike', 'https://mail.example.org.elsewhere.test');

  it('has the active account first, and none of another server', () => {
    const all = [other, own, lookalike, paired];
    expect(webmailAccounts(all, 'paired', LINKS).map((a) => a.id)).toEqual(['paired', 'own']);
    expect(webmailAccounts(all, 'other', LINKS).map((a) => a.id)).toEqual(['own', 'paired']);
    expect(webmailAccounts([other], 'other', LINKS)).toEqual([]);
  });
});

describe('findInAccount', () => {
  it('finds an own message with its thread', async () => {
    const client = clientWith('a', { 'a/Email/get': [{ id: 'M1', threadId: 'T1' }] });
    expect(await findInAccount(linkTo('/mail/message/M1'), client)).toMatchObject({ kind: 'message', emailId: 'M1', threadId: 'T1' });
    expect(await findInAccount(linkTo('/mail/message/M2'), client)).toBeNull();
  });

  it('finds a message in a shared mailbox only through an account that reaches it', async () => {
    const link = linkTo('/mail/message/M1?account=s');
    const items = { 's/Email/get': [{ id: 'M1', threadId: 'T1' }] };
    expect(await findInAccount(link, clientWith('a', items, ['s']))).toMatchObject({ emailId: 'M1', threadId: 'T1', jmapAccountId: 's' });
    const without = clientWith('b', items);
    expect(await findInAccount(link, without)).toBeNull();
    expect(without.request).not.toHaveBeenCalled();
    // `?account=` may also name the user's own mailbox.
    expect(await findInAccount(link, clientWith('s', items))).not.toHaveProperty('jmapAccountId');
  });

  it('names shared folders, contacts and events as the app lists them', async () => {
    const client = clientWith('a', {
      's/Mailbox/get': [{ id: 'f1', role: 'inbox' }, { id: 'f2' }],
      's/ContactCard/get': [{ id: 'C1' }],
      's/CalendarEvent/get': [{ id: 'E1' }],
    }, ['s']);
    expect(await findInAccount(linkTo('/mail/folder/f2?account=s'), client)).toMatchObject({ ref: 's:f2' });
    expect(await findInAccount(linkTo('/mail/folder/inbox?account=s'), client)).toMatchObject({ ref: 's:f1' });
    expect(await findInAccount(linkTo('/mail/folder/sent?account=s'), client)).toBeNull();
    expect(await findInAccount(linkTo('/contacts/s%3AC1'), client)).toMatchObject({ contactId: 's:C1' });
    expect(await findInAccount(linkTo('/calendar/event/E1?account=s'), client)).toMatchObject({ eventId: 'E1', jmapAccountId: 's' });
  });

  it('tells a refusal from a server that could not say', async () => {
    const failing = (type: string) => ({ ...clientWith('a', {}), request: async () => ({ methodResponses: [['error', { type }, '0']] }) }) as unknown as LookupClient;
    expect(await findInAccount(linkTo('/mail/message/M1'), failing('accountNotFound'))).toBeNull();
    await expect(findInAccount(linkTo('/mail/message/M1'), failing('serverUnavailable'))).rejects.toThrow();
  });
});

describe('openWebmailLink', () => {
  function opener(clients: Record<string, LookupClient | null>, locked = false) {
    const ids = Object.keys(clients);
    return {
      accounts: ids.map((id) => ({ id })),
      activeAccountId: ids[0] ?? null,
      clientFor: vi.fn(async (id: string) => clients[id]),
      enterAccount: vi.fn(async (_id: string) => true),
      navigate: vi.fn(async (_link: object) => true),
      report: vi.fn((_problem: string) => undefined),
      cancelled: () => locked,
      taken: vi.fn(),
    } satisfies WebmailLinkOpener;
  }
  const having = clientWith('a', { 'a/Email/get': [{ id: 'M1', threadId: 'T1' }] });
  const empty = () => clientWith('b', {});
  const message = linkTo('/mail/message/M1');

  it('opens in the active account without asking the others', async () => {
    const o = opener({ one: having, two: empty() });
    await openWebmailLink(message, o);
    expect(o.clientFor.mock.calls).toEqual([['one']]);
    expect(o.enterAccount).toHaveBeenCalledWith('one');
    expect(o.navigate).toHaveBeenCalledWith(expect.objectContaining({ kind: 'message', threadId: 'T1' }));
    expect(o.taken).toHaveBeenCalledTimes(1);
    expect(o.report).not.toHaveBeenCalled();
  });

  it('moves on to the account that has it', async () => {
    const o = opener({ one: empty(), two: having });
    await openWebmailLink(message, o);
    expect(o.enterAccount.mock.calls).toEqual([['two']]);
  });

  it('says when no account has it, and stays where it is', async () => {
    const o = opener({ one: empty(), two: empty() });
    await openWebmailLink(message, o);
    expect(o.report.mock.calls).toEqual([['not-found']]);
    expect(o.enterAccount).not.toHaveBeenCalled();
    expect(o.navigate).not.toHaveBeenCalled();
    expect(o.taken).toHaveBeenCalledTimes(1);
  });

  it('says when no account of the webmail is signed in', async () => {
    const o = opener({});
    await openWebmailLink(message, o);
    expect(o.report.mock.calls).toEqual([['no-account']]);
  });

  it('does not take another account\'s item while the active one cannot answer', async () => {
    const o = opener({ one: null, two: having });
    await openWebmailLink(message, o);
    expect(o.navigate).not.toHaveBeenCalled();
    expect(o.report.mock.calls).toEqual([['failed']]);
  });

  it('skips another account that cannot answer', async () => {
    const o = opener({ one: empty(), two: null, three: having });
    await openWebmailLink(message, o);
    expect(o.enterAccount.mock.calls).toEqual([['three']]);
    const none = opener({ one: empty(), two: null });
    await openWebmailLink(message, none);
    expect(none.report.mock.calls).toEqual([['failed']]);
  });

  it('shows nothing and keeps the link when the app is locked meanwhile', async () => {
    const o = opener({ one: having }, true);
    await openWebmailLink(message, o);
    expect(o.taken).not.toHaveBeenCalled();
    expect(o.navigate).not.toHaveBeenCalled();
    expect(o.report).not.toHaveBeenCalled();
  });

  it('opens a screen or a draft without asking a server', async () => {
    const o = opener({ one: having });
    await openWebmailLink(linkTo('/compose?to=a%40example.org'), o);
    expect(o.clientFor).not.toHaveBeenCalled();
    expect(o.navigate).toHaveBeenCalledWith(expect.objectContaining({ kind: 'compose' }));
  });
});
