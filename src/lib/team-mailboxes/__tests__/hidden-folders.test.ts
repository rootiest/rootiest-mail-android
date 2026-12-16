import { describe, expect, it } from 'vitest';
import { isTeamNotesFolder, withoutHiddenFolders, withoutNotes } from '../hidden-folders';

describe('the notes folder', () => {
  it('is the "Team notes" folder at the root of an account that is not the user\'s own', () => {
    expect(isTeamNotesFolder({ name: 'Team notes' }, false)).toBe(true);
    expect(isTeamNotesFolder({ name: 'Team notes' }, true)).toBe(false);
    expect(isTeamNotesFolder({ name: 'Team notes', parentId: 'a' }, false)).toBe(false);
    expect(isTeamNotesFolder({ name: 'Team notes', role: 'archive' }, false)).toBe(false);
    expect(isTeamNotesFolder({ name: 'team notes' }, false)).toBe(false);
  });

  it('leaves a kept folder list, the user\'s own of that name stays', () => {
    const own = { id: 'a', name: 'Team notes', isShared: false };
    const inbox = { id: 'g:i', name: 'Inbox', role: 'inbox', isShared: true };
    expect(withoutHiddenFolders([own, inbox, { id: 'g:n', name: 'Team notes', isShared: true }])).toEqual([own, inbox]);
  });

  it('is kept out of a query next to any filter', () => {
    expect(withoutNotes()).toEqual({ notKeyword: '$bulwark-note' });
    expect(withoutNotes({})).toEqual({ notKeyword: '$bulwark-note' });
    const or = { operator: 'OR', conditions: [{ text: 'a' }, { text: 'b' }] };
    expect(withoutNotes({ operator: 'AND', conditions: [{ text: 'a' }] })).toEqual({ operator: 'AND', conditions: [{ text: 'a' }, { notKeyword: '$bulwark-note' }] });
    expect(withoutNotes(or)).toEqual({ operator: 'AND', conditions: [or, { notKeyword: '$bulwark-note' }] });
  });
});
