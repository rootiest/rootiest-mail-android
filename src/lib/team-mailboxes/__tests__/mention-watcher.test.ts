import { afterEach, describe, expect, it } from 'vitest';
import { FakeTeamServer, GROUP } from '../../../stores/__tests__/helpers/fake-team-server';
import { dispatchStateChange } from '../../state-change-bus';
import { buildNoteEmail, type NoteEntry } from '../note-format';
import { messageOfNote, watchMentions, type MentionWatch } from '../mention-watcher';

const ref = { key: `login|${GROUP}`, loginId: 'login', accountId: GROUP, groupAddress: 'tm-team@example.org' };
const bob = { name: 'Bob Baker', email: 'tm-bob@example.org' };

function addNote(server: FakeTeamServer, extra: Partial<Parameters<typeof buildNoteEmail>[0]> = {}, at = Date.now()) {
  const { email } = buildNoteEmail({
    mailboxId: 'notes', author: bob, groupAddress: ref.groupAddress, subject: 'Offer',
    key: 'orig-1@client.example', threadId: 't1', kind: 'note', text: 'look', mentions: ['me'], ...extra,
  });
  return server.addNote(email, new Date(at).toISOString());
}

let watch: MentionWatch | null = null;
afterEach(() => { watch?.stop(); watch = null; });

function start(server: FakeTeamServer) {
  const heard: string[] = [];
  const away = { now: false };
  watch = watchMentions([{ ref, client: server.client() }], (_team, note) => heard.push(note.id), () => away.now);
  const change = async () => {
    dispatchStateChange({ '@type': 'StateChange', changed: { [GROUP]: { Email: server.state } } });
    await watch!.settled();
  };
  return { heard, away, change };
}

describe('mentions while the app is open', () => {
  it('tells of a new mention once, and not of those there before', async () => {
    const server = new FakeTeamServer();
    addNote(server);
    const { heard, change } = start(server);
    await watch!.settled();
    expect(heard).toEqual([]);

    const id = addNote(server);
    await change();
    await change();
    expect(heard).toEqual([id]);
  });

  it('says nothing of own notes, other people\'s mentions, assignments and old notes', async () => {
    const server = new FakeTeamServer();
    const { heard, change } = start(server);
    await watch!.settled();
    addNote(server, { author: { name: 'Alice Archer', email: 'tm-alice@example.org' } });
    addNote(server, { mentions: ['bob'] });
    addNote(server, { kind: 'assigned', text: '' });
    addNote(server, {}, Date.now() - 25 * 3_600_000);
    await change();
    expect(heard).toEqual([]);
  });

  it('leaves what came while the app was away to the notification', async () => {
    const server = new FakeTeamServer();
    const { heard, away, change } = start(server);
    await watch!.settled();
    away.now = true;
    addNote(server);
    await change();
    away.now = false;
    watch!.restart();
    await change();
    expect(heard).toEqual([]);
    const id = addNote(server);
    await change();
    expect(heard).toEqual([id]);
  });

  it('finds the message a note is about', async () => {
    const server = new FakeTeamServer();
    server.threads.t1 = ['mail-1', 'mail-2'];
    const team = { ref, client: server.client() };
    const note = { key: 'orig-1@client.example', threadId: 't1' } as NoteEntry;
    expect((await messageOfNote(team, note))?.id).toBe('mail-1');
    expect((await messageOfNote(team, { ...note, key: 'gone@client.example' }))?.id).toBe('mail-2');
    expect((await messageOfNote(team, { ...note, key: `jmap:${GROUP}/mail-9` }))?.id).toBe('mail-9');
  });
});
