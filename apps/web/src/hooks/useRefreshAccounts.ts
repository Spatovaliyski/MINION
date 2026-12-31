import type { Id } from '@orc/contracts';
import { useErrorToast } from 'hooks/useErrorToast';
import * as React from 'react';
import { AccountsService } from 'services/Accounts';

/** Checks login and quota of the given accounts now. One that fails doesn't stop the others. */
export const useRefreshAccounts: () => { refreshing: boolean; refresh: (accountIds: readonly Id[]) => Promise<void> } = () => {
  const { toastError } = useErrorToast();
  const [service] = React.useState(() => new AccountsService());
  const [refreshing, setRefreshing] = React.useState(false);

  const refresh = async (accountIds: readonly Id[]) => {
    setRefreshing(true);
    const results = await Promise.allSettled(accountIds.map(id => service.refresh(id)));
    setRefreshing(false);
    const failed = results.find(result => result.status === 'rejected');
    if (failed) toastError(failed.reason);
  };

  return { refreshing, refresh };
};
