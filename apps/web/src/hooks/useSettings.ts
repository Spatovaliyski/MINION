import type { Settings, SettingsPatch } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import { useErrorToast } from 'hooks/useErrorToast';
import * as React from 'react';
import { MachineService } from 'services/Machine';

/** The settings of this computer. Both ways to save keep the old ones when the PC refuses the change. */
export const useSettings: () => {
  settings: Settings | null;
  error: boolean;
  saving: boolean;
  save: (change: NonNullable<SettingsPatch['general']>) => Promise<void>;
  /** What decides what runs on the PC and who can reach it. Only the PC itself may. */
  saveMachine: (change: NonNullable<SettingsPatch['machine']>) => Promise<void>;
} = () => {
  const { toastError } = useErrorToast();
  const { busy, run } = useAction();
  const [service] = React.useState(() => new MachineService());
  const [settings, setSettings] = React.useState<Settings | null>(null);
  const [error, setError] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const next = await service.settings();
        if (!cancelled) setSettings(next);
      } catch (error) {
        if (cancelled) return;
        setError(true);
        toastError(error);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [service, toastError]);

  const keep = async (change: () => Promise<Settings>) => {
    const saved = await run(change);
    if (saved) setSettings(saved.value);
  };

  return { settings, error, saving: busy, save: change => keep(() => service.updateSettings(change)), saveMachine: change => keep(() => service.updateMachineSettings(change)) };
};
