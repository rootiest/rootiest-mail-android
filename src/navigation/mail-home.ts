import { inboxBackTarget } from '../lib/list-back';
import { showUnifiedSection } from '../lib/unified-section';
import { useAccountStore } from '../stores/account-store';
import { useEmailStore } from '../stores/email-store';
import { useSettingsStore, type MailTabHome } from '../stores/settings-store';
import { isUnifiedViewShown, showMailFolders, showUnifiedView, useUnifiedView, type UnifiedViewTarget } from './unified-view';

/**
 * Where a tap on the open Mail tab leads: to its home list, or nowhere when
 * that is already on show. All inboxes counts only while the drawer offers it.
 */
export function mailHomeStep(opts: {
  home: MailTabHome;
  unifiedOffered: boolean;
  shown: UnifiedViewTarget | null;
  /** Another folder than the Inbox is open. */
  outsideInbox: boolean;
  /** A search or a tag view is open. */
  searching: boolean;
}): 'stay' | 'inbox' | 'all-inboxes' {
  if (opts.home === 'all-inboxes' && opts.unifiedOffered) {
    return isUnifiedViewShown(opts.shown, { role: 'inbox' }) ? 'stay' : 'all-inboxes';
  }
  return opts.shown || opts.outsideInbox || opts.searching ? 'inbox' : 'stay';
}

/** Takes the Mail tab to its home list. False when it is already there. */
export function goMailHome(): boolean {
  const { mailTabHome, unifiedCrossAccount, includeGroupInUnified } = useSettingsStore.getState();
  const { mailboxes, currentMailboxId, searchQuery, filters, clearSearchAndFilters, selectMailbox } = useEmailStore.getState();
  const inbox = inboxBackTarget(mailboxes, currentMailboxId);
  const searching = !!searchQuery || !!filters.keyword;
  const step = mailHomeStep({
    home: mailTabHome,
    unifiedOffered: showUnifiedSection({
      accountCount: useAccountStore.getState().accounts.length,
      unifiedCrossAccount,
      includeGroupInUnified,
      hasSharedInbox: mailboxes.some((m) => m.isShared && m.role === 'inbox'),
    }),
    shown: useUnifiedView.getState().target,
    outsideInbox: inbox !== null,
    searching,
  });
  if (step === 'stay') return false;
  if (step === 'all-inboxes') {
    showUnifiedView({ role: 'inbox' });
    return true;
  }
  if (searching) clearSearchAndFilters();
  showMailFolders();
  if (inbox) void selectMailbox(inbox);
  return true;
}
