import { useInterval } from 'hooks/useInterval';
import * as React from 'react';

/** The current time, renewed every `intervalMs`. For ages and running clocks. */
export function useNow(intervalMs: number): number {
  const [now, setNow] = React.useState(() => Date.now());
  useInterval(() => setNow(Date.now()), intervalMs);
  return now;
}
