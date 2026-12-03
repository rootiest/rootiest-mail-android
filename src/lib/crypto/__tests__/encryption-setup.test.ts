// Which addresses "Set up encryption" offers, and the name on the key
// (rootiest/rootiest-wks#8): every address the member sends from, the
// default sending identity first, never a catch-all.
import { describe, expect, it, vi } from 'vitest';

const publishing = vi.hoisted(() => ({
  targets: [] as { email: string; submissionAddress: string }[],
  sent: [] as { from: string; to: string; key?: string }[],
  failFor: '' as string,
}));
vi.mock('../key-publishing', () => ({ publishTargets: vi.fn(async () => publishing.targets) }));
vi.mock('../../../api/key-submission', () => ({
  sendKeySubmission: vi.fn(async (o: { identity: { email: string }; to: string; publicKeyArmored?: string }) => {
    if (o.identity.email.toLowerCase() === publishing.failFor) throw new Error('server said no');
    publishing.sent.push({ from: o.identity.email, to: o.to, key: o.publicKeyArmored });
  }),
}));

import { publishMemberKey, removePublishedKeys, setupAddresses } from '../encryption-setup';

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

describe('publishMemberKey', () => {
  it('sends the key from each publishable address, and goes on past a failure', async () => {
    publishing.sent = [];
    publishing.failFor = 'sam@rootiest.fyi';
    publishing.targets = [
      { email: 'sam@rootiest.org', submissionAddress: 'key-submission@rootiest.org' },
      { email: 'sam@rootiest.fyi', submissionAddress: 'key-submission@rootiest.fyi' },
      { email: 'sam@rootiest.me', submissionAddress: 'key-submission@rootiest.me' },
    ];
    const ids = ['sam@rootiest.org', 'Sam@Rootiest.fyi', 'sam@rootiest.me'].map((e, n) => ({ id: `i${n}`, email: e, name: 'Sam', mayDelete: true }));
    const results = await publishMemberKey({ emails: ['sam@rootiest.org', 'sam@rootiest.fyi', 'sam@rootiest.me'], publicKeyArmored: 'PUBLIC' }, ids);
    expect(results.map((r) => [r.email, r.sent])).toEqual([['sam@rootiest.org', true], ['sam@rootiest.fyi', false], ['sam@rootiest.me', true]]);
    expect(results[1].error).toBe('server said no');
    expect(publishing.sent).toEqual([
      { from: 'sam@rootiest.org', to: 'key-submission@rootiest.org', key: 'PUBLIC' },
      { from: 'sam@rootiest.me', to: 'key-submission@rootiest.me', key: 'PUBLIC' },
    ]);
  });
});

describe('removePublishedKeys', () => {
  it('asks each publishable address to remove its key, with no key attached', async () => {
    publishing.sent = [];
    publishing.failFor = '';
    publishing.targets = [{ email: 'sam@rootiest.org', submissionAddress: 'key-submission@rootiest.org' }];
    const ids = [{ id: 'a', email: 'sam@rootiest.org', name: 'Sam', mayDelete: false }, { id: 'b', email: '*@rootiest.me', name: '', mayDelete: true }];
    const results = await removePublishedKeys(ids);
    expect(results).toEqual([{ email: 'sam@rootiest.org', sent: true }]);
    expect(publishing.sent).toEqual([{ from: 'sam@rootiest.org', to: 'key-submission@rootiest.org', key: undefined }]);
  });
});
