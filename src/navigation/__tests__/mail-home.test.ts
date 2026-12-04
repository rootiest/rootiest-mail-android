// A tap on the open Mail tab goes to its home list (navigation/mail-home).
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  settings: { mailTabHome: 'inbox', unifiedCrossAccount: false, includeGroupInUnified: true },
  accounts: { accounts: [{}] as unknown[] },
  email: {
    mailboxes: [{ id: 'in', role: 'inbox' }, { id: 'arc', role: 'archive' }] as unknown[],
    currentMailboxId: 'in', searchQuery: '', filters: {} as Record<string, unknown>,
    clearSearchAndFilters: vi.fn(), selectMailbox: vi.fn(),
  },
}));
vi.mock('../../stores/settings-store', () => ({ useSettingsStore: { getState: () => h.settings } }));
vi.mock('../../stores/account-store', () => ({ useAccountStore: { getState: () => h.accounts } }));
vi.mock('../../stores/email-store', () => ({ useEmailStore: { getState: () => h.email } }));

import { goMailHome, mailHomeStep } from '../mail-home';
import { showUnifiedView, useUnifiedView } from '../unified-view';

const base = { home: 'inbox' as const, unifiedOffered: true, shown: null, outsideInbox: false, searching: false };

describe('mailHomeStep', () => {
  it('returns to the Inbox from anywhere else', () => {
    expect(mailHomeStep(base)).toBe('stay');
    expect(mailHomeStep({ ...base, outsideInbox: true })).toBe('inbox');
    expect(mailHomeStep({ ...base, searching: true })).toBe('inbox');
    expect(mailHomeStep({ ...base, shown: { role: 'inbox' } })).toBe('inbox');
  });

  it('returns to All inboxes when that is the choice and it is offered', () => {
    const all = { ...base, home: 'all-inboxes' as const };
    expect(mailHomeStep(all)).toBe('all-inboxes');
    expect(mailHomeStep({ ...all, shown: { role: 'sent' } })).toBe('all-inboxes');
    expect(mailHomeStep({ ...all, shown: { role: 'inbox' } })).toBe('stay');
    expect(mailHomeStep({ ...all, unifiedOffered: false })).toBe('stay');
    expect(mailHomeStep({ ...all, unifiedOffered: false, outsideInbox: true })).toBe('inbox');
  });
});

describe('goMailHome', () => {
  it('leaves the unified view, the search and the folder', () => {
    expect(goMailHome()).toBe(false);
    h.email.currentMailboxId = 'arc';
    h.email.searchQuery = 'invoice';
    showUnifiedView({ view: 'all' });
    expect(goMailHome()).toBe(true);
    expect(useUnifiedView.getState().target).toBeNull();
    expect(h.email.clearSearchAndFilters).toHaveBeenCalledOnce();
    expect(h.email.selectMailbox).toHaveBeenCalledWith('in');
  });
});
