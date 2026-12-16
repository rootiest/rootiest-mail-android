import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildNoteEmail } from '../../lib/team-mailboxes/note-format';
import { SEEN_METADATA_KEY, decodeSeen } from '../../lib/team-mailboxes/seen';
import type { TeamRef } from '../../lib/team-mailboxes/team';
import {
  applyChanges, ensureTeamLoaded, flushSeen, markConversationSeen, resetTeamMailboxStore, rowNotesInfo, useTeamMailboxStore,
} from '../team-mailbox-store';
import { FakeTeamServer, GROUP } from './helpers/fake-team-server';

const ref: TeamRef = { key: `login|${GROUP}`, loginId: 'login', accountId: GROUP, groupAddress: 'tm-team@example.org' };
const bob = { name: 'Bob Baker', email: 'tm-bob@example.org' };
const HOUR = 3_600_000;

function addNote(server: FakeTeamServer, at: number, extra: Partial<Parameters<typeof buildNoteEmail>[0]> = {}) {
  const { email } = buildNoteEmail({
    mailboxId: 'notes', author: bob, groupAddress: ref.groupAddress, subject: 'Offer',
    key: 'k@x', threadId: 't1', kind: 'note', text: 'x', ...extra,
  });
  return server.addNote(email, new Date(at).toISOString());
}
const row = (threadId = 't1') => rowNotesInfo(useTeamMailboxStore.getState().teams[ref.key], threadId);
const stored = (server: FakeTeamServer) => decodeSeen(server.privateMetadata?.[SEEN_METADATA_KEY]);

beforeEach(() => resetTeamMailboxStore());
afterEach(() => resetTeamMailboxStore());

describe('the dot for notes not seen yet', () => {
  it('starts without dots, shows one for a later note and drops it once seen', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    const now = Date.now();
    addNote(server, now - 5 * HOUR);
    await ensureTeamLoaded(ref, server.client());
    expect(row()).toEqual({ count: 1, unseen: false });

    addNote(server, now - HOUR);
    addNote(server, now - HOUR, { threadId: 't2', author: { name: 'Alice Archer', email: 'tm-alice@example.org' } });
    addNote(server, now - HOUR, { threadId: 't3', kind: 'done', text: '' });
    await applyChanges(ref.key);
    expect(row()).toEqual({ count: 2, unseen: true });
    expect(row('t2')).toEqual({ count: 1, unseen: false });
    expect(row('t3')).toEqual({ count: 0, unseen: false });

    markConversationSeen(ref.key, ['t1']);
    expect(row()).toEqual({ count: 2, unseen: false });
  });

  it('keeps what the webmail saw meanwhile when it saves', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    const now = Math.floor(Date.now() / 60_000) * 60_000;
    server.privateMetadata = { [SEEN_METADATA_KEY]: { v: 1, a: { [GROUP]: { b: ((now - 9 * HOUR) / 60_000).toString(36), s: {} } } } };
    addNote(server, now - 2 * HOUR);
    addNote(server, now - 2 * HOUR, { threadId: 't2' });
    await ensureTeamLoaded(ref, server.client());
    expect(row('t2').unseen).toBe(true);

    server.privateMetadata = { [SEEN_METADATA_KEY]: { v: 1, a: { [GROUP]: {
      b: ((now - 9 * HOUR) / 60_000).toString(36), s: { t2: ((now - HOUR) / 60_000).toString(36) },
    } } } };
    markConversationSeen(ref.key, ['t1']);
    await flushSeen('login');

    expect(Object.keys(stored(server)[GROUP].threads).sort()).toEqual(['t1', 't2']);
    expect(stored(server)[GROUP].baseline).toBe(now - 9 * HOUR);
    expect(row('t2').unseen).toBe(false);
  });

  it('never saves over a map it could not read', async () => {
    const server = new FakeTeamServer();
    server.addNotesFolder();
    addNote(server, Date.now() - HOUR);
    const client = server.client();
    client.getPrivateMetadata = vi.fn(async () => null);
    await ensureTeamLoaded(ref, client);
    markConversationSeen(ref.key, ['t1']);
    await flushSeen('login');
    expect(server.calls).not.toContain('setPrivateMetadata');
  });
});
