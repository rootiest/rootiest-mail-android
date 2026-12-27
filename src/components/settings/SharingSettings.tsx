import React from 'react';
import { useDelegationAvailable } from '../../lib/delegation/use-delegation-available';
import { useShareLinksAvailable } from '../../lib/use-share-links-available';
import { DelegateSettings } from './DelegateSettings';
import { SharedLinksSection } from './SharedLinksSection';

// Settings > Sharing: the people with access (upstream's page) and, for
// Rootiest accounts, the links to files. Either can be there without the other.
export function SharingSettings() {
  const delegates = useDelegationAvailable();
  const links = useShareLinksAvailable();
  return (
    <>
      {delegates ? <DelegateSettings /> : null}
      {links ? <SharedLinksSection /> : null}
    </>
  );
}
