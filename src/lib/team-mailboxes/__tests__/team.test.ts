import { describe, expect, it } from 'vitest';
import type { OrgPolicy } from '../../org-policy';
import { teamMailboxesOn } from '../team';

const policy = (enabled: boolean | undefined, scopes: unknown[] = []) => ({
  features: {}, restrictions: {}, defaults: {}, scopes,
  ...(enabled === undefined ? {} : { organisation: { teamMailboxes: { enabled } } }),
}) as unknown as OrgPolicy;

describe('whether notes are on', () => {
  it('follows the organisation, off without a word from it', () => {
    expect(teamMailboxesOn(policy(true), 'a@example.org', 'team@example.org')).toBe(true);
    expect(teamMailboxesOn(policy(false), 'a@example.org', 'team@example.org')).toBe(false);
    expect(teamMailboxesOn(policy(undefined), 'a@example.org', 'team@example.org')).toBe(false);
    expect(teamMailboxesOn(null, 'a@example.org', 'team@example.org')).toBe(false);
  });

  it('is on only in the group a scope names', () => {
    const scoped = policy(false, [{ id: 's', name: 's', match: { groups: ['team@example.org'] }, policy: { organisation: { teamMailboxes: { enabled: true } } } }]);
    expect(teamMailboxesOn(scoped, 'a@example.org', 'team@example.org')).toBe(true);
    expect(teamMailboxesOn(scoped, 'a@example.org', 'team2@example.org')).toBe(false);
  });
});
