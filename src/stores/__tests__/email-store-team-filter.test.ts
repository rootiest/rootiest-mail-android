import { describe, expect, it } from 'vitest';
import { teamFilterCondition } from '../../lib/team-mailboxes/list-filter';
import { effectiveFolderScope } from '../email-store';

describe('team list filters', () => {
  it('asks the server with the webmail\'s conditions', () => {
    expect(teamFilterCondition('open', 'Me')).toEqual({ notKeyword: '$done' });
    expect(teamFilterCondition('mine', 'Me')).toEqual({ hasKeyword: '$assigned:me' });
    expect(teamFilterCondition('mentions', 'Me')).toEqual({ someInThreadHaveKeyword: '$bulwark-mention-me' });
    expect(teamFilterCondition('notes', 'Me')).toEqual({ someInThreadHaveKeyword: '$bulwark-notes' });
  });

  it('keeps a search in the team\'s folder unless another scope is picked', () => {
    expect(effectiveFolderScope('offer', { team: 'open' }, 'inbox', 'all')).toBe('current');
    expect(effectiveFolderScope('offer', { team: 'open', folder: 'all' }, 'inbox', 'all')).toBe('all');
    expect(effectiveFolderScope('offer', {}, 'inbox', 'all')).toBe('all');
  });
});
