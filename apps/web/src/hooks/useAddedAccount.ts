import type { AccountView } from '@orc/contracts';
import { useOverview } from 'hooks/useLive';
import * as React from 'react';

/**
 * The account that is being set up: the answer until the event stream has brought it, the live one
 * from then on. `isGone` says that it was listed and isn't any more: the daemon removes a new entry
 * by itself when its login belongs to another account.
 */
export function useAddedAccount() {
  const [added, setAdded] = React.useState<AccountView | null>(null);
  const live = useOverview()?.accounts.find(account => account.id === added?.id);
  const [wasListed, setWasListed] = React.useState(false);
  if (live && !wasListed) setWasListed(true);

  return {
    account: added ? (live ?? added) : null,
    isGone: added !== null && wasListed && !live,
    setAdded,
    /** Back to the start, for another account. */
    restart: () => {
      setAdded(null);
      setWasListed(false);
    },
  };
}
