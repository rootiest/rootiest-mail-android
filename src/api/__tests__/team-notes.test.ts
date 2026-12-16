import { beforeEach, describe, expect, it, vi } from 'vitest';

const { client, request } = vi.hoisted(() => {
  const req = vi.fn();
  return {
    request: req,
    client: {
      accountId: 'me', connectedAccountId: 'me' as string | null, username: 'alice@example.org', serverUrl: 'https://mail.example.org',
      currentSession: { accounts: { g: { name: 'team@example.org', isReadOnly: false } } },
      request: req,
      getMaxObjectsInGet: vi.fn(() => 500), getMaxObjectsInSet: () => 500, getMaxCallsInRequest: () => 16,
      getAccountName: () => undefined, hasCapability: () => true, hasAccountCapability: () => false,
      getSharedMailAccounts: () => [{ id: 'g', name: 'team@example.org' }],
    },
  };
});
vi.mock('../jmap-client', () => ({ jmapClient: client }));

import { currentTeamClient, resetTeamClients } from '../team-notes';
import { getMailboxes, getSharedMailboxes, queryEmails, searchEmails } from '../email';

const answer = (...responses: unknown[]) => request.mockResolvedValueOnce({ methodResponses: responses });

beforeEach(() => {
  request.mockReset();
  resetTeamClients();
  client.username = 'alice@example.org';
});

describe('a team\'s notes folder', () => {
  const list = [{ id: 'i', name: 'Inbox', role: 'inbox' }, { id: 'n', name: 'Team notes' }];

  it('is in no folder list of a shared account, only the notes see it', async () => {
    answer(['Mailbox/get', { list }, '0']);
    expect((await getSharedMailboxes()).map((m) => m.originalId)).toEqual(['i']);
    answer(['Mailbox/get', { list, state: 's' }, '0']);
    expect((await currentTeamClient()!.getFolders('g')).map((m) => m.id)).toEqual(['i', 'n']);
  });

  it('is an ordinary folder in the user\'s own account', async () => {
    answer(['Mailbox/get', { list: [{ id: 'n', name: 'Team notes' }], state: 's' }, '0']);
    expect(await getMailboxes()).toHaveLength(1);
  });

  it('is kept out of searches that name no folder, in shared accounts only', async () => {
    const filterOf = () => request.mock.calls.at(-1)![0][0][1].filter;
    answer(['Email/query', { ids: [] }, '0']);
    await searchEmails('offer', undefined, 10, 'g');
    expect(filterOf()).toEqual({ operator: 'AND', conditions: [{ text: 'offer' }, { notKeyword: '$bulwark-note' }] });
    answer(['Email/query', { ids: [] }, '0']);
    await searchEmails('offer', 'i', 10, 'g');
    expect(filterOf()).toEqual({ inMailbox: 'i', text: 'offer' });
    answer(['Email/query', { ids: [] }, '0']);
    await queryEmails(undefined);
    expect(filterOf()).toEqual({});
  });
});

describe('the client of a login', () => {
  it('is the same one while the login is, and again when it is back', () => {
    const first = currentTeamClient();
    expect(currentTeamClient()).toBe(first);
    client.username = 'bob@example.org';
    expect(currentTeamClient()).not.toBe(first);
    client.username = 'alice@example.org';
    expect(currentTeamClient()).toBe(first);
  });

  it('sends nothing once another login is signed in', async () => {
    const alice = currentTeamClient()!;
    client.username = 'bob@example.org';
    await expect(alice.createTeamNote('g', {})).rejects.toThrow('Another account');
    await expect(alice.destroyTeamNote('g', 'n1')).rejects.toThrow('Another account');
    await expect(alice.updateKeywords(['m'], { $done: true }, 'g')).rejects.toThrow('Another account');
    expect(alice.supportsPrincipals()).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it('gives the server\'s reason for a note it refused', async () => {
    answer(['Email/set', { notCreated: { note: { type: 'overQuota' } } }, '0']);
    await expect(currentTeamClient()!.createTeamNote('g', {})).rejects.toMatchObject({ type: 'overQuota' });
  });

  it('makes the folder unsubscribed and shared like the Inbox, and keeps it when sharing fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    answer(['Mailbox/set', { created: { notes: { id: 'n' } } }, '0']);
    answer(['Mailbox/set', { notUpdated: { n: { type: 'forbidden' } } }, '0']);
    const share = { bob: { mayReadItems: true } };
    expect(await currentTeamClient()!.createTeamNotesFolder('g', 'Team notes', share)).toBe('n');
    expect(request.mock.calls[0][0][0][1]).toEqual({ accountId: 'g', create: { notes: { name: 'Team notes', isSubscribed: false } } });
    expect(request.mock.calls[1][0][0][1]).toEqual({ accountId: 'g', update: { n: { shareWith: share } } });
    warn.mockRestore();
  });

  it('reads notes in slices and keeps the first answer\'s state', async () => {
    client.getMaxObjectsInGet.mockReturnValueOnce(2);
    answer(['Email/get', { list: [{ id: '1' }, { id: '2' }], state: 'a' }, '0']);
    answer(['Email/get', { list: [{ id: '3' }], state: 'b' }, '0']);
    expect(await currentTeamClient()!.getTeamNotes('g', ['1', '2', '3'], ['id'])).toEqual({ list: [{ id: '1' }, { id: '2' }, { id: '3' }], state: 'a' });
  });
});
