import { OrcError, type ErrorCode } from '@orc/contracts';
import * as React from 'react';
import { AccessService } from 'services/Access';
import { deviceName } from 'utils/deviceName';

/** `error` stays on the page instead of in a toast: without a pairing there is nothing else to show. */
export const useExchangeCode: () => {
  exchanging: boolean;
  error: ErrorCode | null;
  /** Resolves true once this device has its cookie. */
  exchange: (code: string, name?: string) => Promise<boolean>;
} = () => {
  const [service] = React.useState(() => new AccessService());
  const [exchanging, setExchanging] = React.useState(false);
  const [error, setError] = React.useState<ErrorCode | null>(null);

  const exchange = React.useCallback(
    async (code: string, name = deviceName(navigator.userAgent)) => {
      setExchanging(true);
      setError(null);
      try {
        await service.exchange(code, name);
        return true;
      } catch (error) {
        setError(error instanceof OrcError ? error.code : 'internal');
        return false;
      } finally {
        setExchanging(false);
      }
    },
    [service],
  );

  return { exchanging, error, exchange };
};
