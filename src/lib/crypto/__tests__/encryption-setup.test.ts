// Which addresses "Set up encryption" offers, and the name on the key
// (rootiest/rootiest-wks#8): every address the member sends from, the
// default sending identity first, never a catch-all.
import { describe, expect, it } from 'vitest';
import { setupAddresses } from '../encryption-setup';

const id = (id: string, email: string, name = '', mayDelete = true) => ({ id, email, name, mayDelete });

describe('setupAddresses', () => {
  it('puts the default identity first and takes its name', () => {
    const ids = [id('a', 'sam@rootiest.fyi', 'Sam F'), id('b', 'Sam@Rootiest.org', 'Sam', false), id('c', 'sam@rootiest.me', 'Sam M')];
    expect(setupAddresses(ids, 'sam@rootiest.org')).toEqual({
      emails: ['sam@rootiest.org', 'sam@rootiest.fyi', 'sam@rootiest.me'],
      name: 'Sam',
    });
  });

  it('prefers the identity chosen as default', () => {
    const ids = [id('a', 'sam@rootiest.org', 'Sam', false), id('b', 'sam@rootiest.me', 'Sam M')];
    expect(setupAddresses(ids, 'sam@rootiest.org', 'b').emails).toEqual(['sam@rootiest.me', 'sam@rootiest.org']);
  });

  it('leaves out catch-alls and repeats', () => {
    const ids = [id('a', 'sam@rootiest.org', 'Sam', false), id('b', '*@rootiest.me'), id('c', 'SAM@rootiest.org')];
    expect(setupAddresses(ids, 'sam@rootiest.org').emails).toEqual(['sam@rootiest.org']);
  });

  it('copes with no identities', () => {
    expect(setupAddresses([], null)).toEqual({ emails: [], name: '' });
  });
});
