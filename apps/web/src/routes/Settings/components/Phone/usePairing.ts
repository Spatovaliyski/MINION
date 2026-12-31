import type { DeviceView, Ms } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import { useInterval } from 'hooks/useInterval';
import * as React from 'react';

/** How soon after a scan the code leaves the screen. */
const POLL_MS = 2000;
const TICK_MS = 1000;

/**
 * The one-time code shown for a new device, made by `make` and withdrawn by `cancel`. Kept only in
 * memory, taken off the screen once a device used it, and withdrawn when the page is left.
 */
export const usePairing: <T extends { expiresAt: Ms }>(
  source: { make: () => Promise<T>; cancel: () => Promise<void> },
  refetchDevices: () => Promise<DeviceView[] | null>,
) => {
  pairing: T | null;
  secondsLeft: number;
  /** The device that used the latest code. */
  added: DeviceView | null;
  busy: boolean;
  create: () => Promise<void>;
} = <T extends { expiresAt: Ms }>(
  source: { make: () => Promise<T>; cancel: () => Promise<void> },
  refetchDevices: () => Promise<DeviceView[] | null>,
) => {
  const { busy, run } = useAction();
  const latest = React.useRef(source);
  const [pairing, setPairing] = React.useState<T | null>(null);
  const [added, setAdded] = React.useState<DeviceView | null>(null);
  const [now, setNow] = React.useState(() => Date.now());
  /** Who was paired before the code was made, to tell the new device apart. Null when that could not be loaded. */
  const known = React.useRef<Set<string> | null>(null);
  const open = React.useRef(false);
  const mounted = React.useRef(true);

  const secondsLeft = pairing ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000)) : 0;

  React.useEffect(() => {
    latest.current = source;
  });
  /** A code nobody can see any more must not stay usable. It expires anyway if this fails. */
  const withdraw = React.useCallback(() => {
    open.current = false;
    void latest.current.cancel().catch(() => {});
  }, []);

  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (open.current) withdraw();
    };
  }, [withdraw]);

  const create = async () => {
    const result = await run(async () => {
      const before = await refetchDevices();
      known.current = before && new Set(before.map(device => device.id));
      return source.make();
    });
    if (!result) return;
    if (!mounted.current) return withdraw();
    open.current = true;
    setAdded(null);
    setNow(Date.now());
    setPairing(result.value);
  };

  useInterval(() => setNow(Date.now()), secondsLeft > 0 ? TICK_MS : null);
  const check = React.useCallback(async () => {
    const devices = await refetchDevices();
    if (!devices || !mounted.current) return;
    // Better to announce nobody than somebody who was there before.
    known.current ??= new Set(devices.map(device => device.id));
    const before = known.current;
    const device = devices.find(({ id, kind }) => kind === 'remote' && !before.has(id));
    if (!device) return;
    // It may have come in another way, and then this code still works.
    if (open.current) withdraw();
    setPairing(null);
    setAdded(device);
  }, [refetchDevices, withdraw]);
  useInterval(check, secondsLeft > 0 ? POLL_MS : null);

  // Once more when the time is up: a phone may have scanned in the last moment.
  const isExpired = pairing !== null && secondsLeft === 0;
  React.useEffect(() => {
    if (isExpired) void check();
  }, [isExpired, check]);

  return { pairing, secondsLeft, added, busy, create };
};
