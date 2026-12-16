import { describe, expect, it } from 'vitest';
import { conversationKeys, noteTime, notesByMessage, teamTarget, timelineText } from '../conversation';
import { assignableList } from '../assignable';
import { mergeTeamPeople } from '../names';
import type { NoteEntry } from '../note-format';

const at = (minute: number) => `2026-12-16T10:${String(minute).padStart(2, '0')}:00Z`;
const note = (id: string, minute: number, extra: Partial<NoteEntry> = {}): NoteEntry => ({
  id, messageId: null, key: 'k', threadId: 't', kind: 'note', author: { name: 'Mabel Moss', email: 'mabel@example.org' },
  at: Date.parse(at(minute)), mentions: [], subject: '', ...extra,
} as NoteEntry);
const t = (_key: string, fallback = '', params: Record<string, string | number> = {}) =>
  fallback.replace(/\{(\w+)\}/g, (_m, name) => String(params[name]));

describe('where notes go', () => {
  const messages = [{ id: 'b', receivedAt: at(10) }, { id: 'a', receivedAt: at(0) }];

  it('after the last message that arrived before them', () => {
    const slots = notesByMessage(messages, [note('early', 5), note('late', 20), note('same', 10)]);
    expect(slots.get('a')!.map((n) => n.id)).toEqual(['early']);
    expect(slots.get('b')!.map((n) => n.id)).toEqual(['late', 'same']);
  });

  it('after the first message when they are older than it', () => {
    expect([...notesByMessage([{ id: 'b', receivedAt: at(10) }], [note('n', 1)]).keys()]).toEqual(['b']);
    expect(notesByMessage([], [note('n', 1)]).size).toBe(0);
  });
});

describe('the message a note is about', () => {
  it('is the newest that isn\'t a draft', () => {
    const messages: Array<{ id: string; receivedAt: string; keywords: Record<string, boolean> }> = [
      { receivedAt: at(5), keywords: {}, id: 'b' }, { receivedAt: at(9), keywords: { $draft: true }, id: 'd' }, { receivedAt: at(1), keywords: {}, id: 'a' },
    ];
    expect(teamTarget(messages)).toMatchObject({ id: 'b' });
  });

  it('names no key for a row whose Message-ID isn\'t known yet', () => {
    expect(conversationKeys([
      { id: '1', messageId: ['<m1@x>'], threadId: 't' }, { id: '2', threadId: 't' }, { id: '3', messageId: null, threadId: 't' },
    ], 'g')).toEqual({ keys: ['m1@x', 'jmap:g/3'], threadIds: ['t'] });
  });
});

describe('the timeline', () => {
  const nameOf = (id: string) => ({ cj: 'Josh Jones', cm: 'Mabel Moss' }[id] ?? null);
  const line = (extra: Partial<NoteEntry>) => timelineText(note('n', 0, extra), nameOf, t);
  const self = { name: 'Mabel Moss', email: 'mabel@example.org', id: 'cm' };

  it('says who did what to whom', () => {
    expect(line({ kind: 'assigned', mentions: ['cj'] })).toBe('Mabel Moss assigned this to Josh Jones');
    expect(line({ kind: 'assigned', mentions: ['zz'] })).toBe('Mabel Moss assigned this to a team member');
    expect(line({ kind: 'assigned', mentions: ['cm'], author: self })).toBe('Mabel Moss took this');
    expect(line({ kind: 'unassigned', mentions: ['cm'], author: self })).toBe('Mabel Moss is no longer on this');
    expect(line({ kind: 'unassigned', mentions: ['cj'] })).toBe('Mabel Moss took Josh Jones off this');
    expect(line({ kind: 'unassigned' })).toBe('Mabel Moss unassigned this');
    expect(line({ kind: 'done' })).toBe('Mabel Moss marked this done');
    expect(line({ kind: 'reopened' })).toBe('Mabel Moss reopened this');
  });

  it('gives the day only when it isn\'t today', () => {
    const now = new Date(2026, 11, 16, 18, 0).getTime();
    expect(noteTime(new Date(2026, 11, 16, 9, 5).getTime(), 'en', false, now)).toBe('09:05');
    expect(noteTime(new Date(2026, 10, 2, 9, 5).getTime(), 'en', false, now)).toMatch(/Nov.*, 09:05$/);
    expect(noteTime(new Date(2025, 10, 2, 9, 5).getTime(), 'en', false, now)).toContain('2025');
  });
});

describe('who Assign to lists', () => {
  const people = mergeTeamPeople({
    self: { id: 'CA', name: 'Alice', email: 'alice@example.org' },
    list: { cb: { name: 'Bob', email: 'bob@example.org' }, cj: { name: 'Josh', email: 'josh@example.org' } },
  });
  const list = (extra: object) => assignableList({ people, chosen: [], picked: {}, found: [], text: '', ...extra }).map((p) => p.id);

  it('the user, who has it, then the team; someone unknown still shows', () => {
    expect(list({ chosen: ['zz', 'cj'] })).toEqual(['ca', 'zz', 'cj', 'cb']);
  });

  it('filters by what was typed, with the directory\'s matches once each', () => {
    const found = [{ id: 'cj', name: 'Josh', email: 'josh@example.org' }, { id: 'cx', name: 'Joshua', email: 'jx@example.org' }];
    expect(list({ text: 'JOSH', found })).toEqual(['cj', 'cx']);
  });
});
