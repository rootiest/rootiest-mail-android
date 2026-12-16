import { beforeEach, describe, expect, it } from 'vitest';
import type { Email } from '../../api/types';
import { showKeywordPatch, useEmailStore } from '../email-store';

const row = (id: string, accountId?: string): Email => ({
  id, threadId: id, mailboxIds: { i: true }, keywords: { $seen: true }, size: 1, receivedAt: '2026-12-16T10:00:00Z',
  ...(accountId ? { jmapAccountId: accountId } : {}),
} as unknown as Email);

describe('a keyword change made by assigning', () => {
  beforeEach(() => useEmailStore.setState({ emails: [row('m1', 'g'), row('m2', 'g')] }));

  it('shows on that message\'s row only, and can be taken back', () => {
    const before = useEmailStore.getState().emails;
    showKeywordPatch('m1', { '$assigned:cj': true }, 'g');
    const after = useEmailStore.getState().emails;
    expect(after[0].keywords).toEqual({ $seen: true, '$assigned:cj': true });
    expect(after[1]).toBe(before[1]);
    showKeywordPatch('m1', { '$assigned:cj': null }, 'g');
    expect(useEmailStore.getState().emails[0].keywords).toEqual({ $seen: true });
  });

  it('leaves a message with the same id in another account alone', () => {
    const before = useEmailStore.getState().emails;
    showKeywordPatch('m1', { $done: true }, 'other');
    expect(useEmailStore.getState().emails).toBe(before);
  });
});
