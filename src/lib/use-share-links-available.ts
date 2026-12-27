import { useMemo } from 'react';
import { shareLinksServerAvailable } from '../api/share-links-server';
import { useAuthStore } from '../stores/auth-store';

/** shareLinksServerAvailable for the active account, kept up to date when the account or its session changes. */
export function useShareLinksAvailable(): boolean {
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const session = useAuthStore((s) => s.session);
  return useMemo(() => {
    void activeAccountId;
    void session;
    return shareLinksServerAvailable();
  }, [activeAccountId, session]);
}
