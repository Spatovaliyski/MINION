import type { DeviceView, Id } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import { useErrorToast } from 'hooks/useErrorToast';
import * as React from 'react';
import { MachineService } from 'services/Machine';
import { PhoneService } from './PhoneService';

/** The paired devices. `refetch` resolves null on failure, after saying so. */
export const useDevices: () => {
  devices: DeviceView[] | null;
  /** The device this page runs on. */
  currentId: Id | null;
  error: boolean;
  removing: boolean;
  refetch: () => Promise<DeviceView[] | null>;
  /** Resolves true once the device is gone. */
  remove: (id: Id) => Promise<boolean>;
} = () => {
  const { toastError } = useErrorToast();
  const { busy, run } = useAction();
  const [service] = React.useState(() => new PhoneService());
  const [machine] = React.useState(() => new MachineService());
  const [devices, setDevices] = React.useState<DeviceView[] | null>(null);
  const [currentId, setCurrentId] = React.useState<Id | null>(null);
  const [error, setError] = React.useState(false);
  const mounted = React.useRef(true);

  const refetch = React.useCallback(async () => {
    try {
      const next = await service.devices();
      if (mounted.current) {
        setDevices(next);
        setError(false);
      }
      return next;
    } catch (error) {
      if (mounted.current) {
        setError(true);
        toastError(error);
      }
      return null;
    }
  }, [service, toastError]);

  React.useEffect(() => {
    mounted.current = true;
    void refetch();
    // Only marks a row, so a failure is left quiet: the list says when the PC can't be reached.
    machine.me().then(
      ({ device }) => mounted.current && setCurrentId(device.id),
      () => {},
    );
    return () => {
      mounted.current = false;
    };
  }, [machine, refetch]);

  const remove = async (id: Id) => {
    if (!(await run(() => service.remove(id)))) return false;
    await refetch();
    return true;
  };

  return { devices, currentId, error, removing: busy, refetch, remove };
};
