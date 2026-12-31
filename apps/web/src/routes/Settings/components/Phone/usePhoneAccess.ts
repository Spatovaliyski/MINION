import type { PhoneAccess } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import { useErrorToast } from 'hooks/useErrorToast';
import { useInterval } from 'hooks/useInterval';
import * as React from 'react';
import { PhoneService } from './PhoneService';

/** A check from outside takes seconds. */
const CHECKING_POLL_MS = 2000;

/** How phone access stands. `turnOn` also checks again; both changes work only on the PC. */
export const usePhoneAccess: () => {
  access: PhoneAccess | null;
  error: boolean;
  busy: boolean;
  reload: () => Promise<void>;
  turnOn: () => Promise<void>;
  turnOff: () => Promise<void>;
} = () => {
  const { toastError } = useErrorToast();
  const { busy, run } = useAction();
  const [service] = React.useState(() => new PhoneService());
  const [access, setAccess] = React.useState<PhoneAccess | null>(null);
  const [error, setError] = React.useState(false);
  const mounted = React.useRef(true);

  const reload = React.useCallback(async () => {
    try {
      const next = await service.access();
      if (!mounted.current) return;
      setAccess(next);
      setError(false);
    } catch (error) {
      if (!mounted.current) return;
      setError(true);
      toastError(error);
    }
  }, [service, toastError]);

  React.useEffect(() => {
    mounted.current = true;
    void reload();
    return () => {
      mounted.current = false;
    };
  }, [reload]);

  useInterval(reload, access?.state === 'checking' && !busy ? CHECKING_POLL_MS : null);

  const change = async (action: () => Promise<PhoneAccess>) => {
    const result = await run(action);
    if (!result || !mounted.current) return;
    setAccess(result.value);
    setError(false);
  };

  return { access, error, busy, reload, turnOn: () => change(() => service.turnOn()), turnOff: () => change(() => service.turnOff()) };
};
