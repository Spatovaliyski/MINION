import type { InstallView } from '@orc/contracts';

/** How far a running install is, as the text for its line and a number while there is one. */
export const installState = ({ phase, receivedBytes, totalBytes }: InstallView): { key: string; percent: number | null } => {
  const percent = phase === 'downloading' && totalBytes ? Math.min(100, Math.floor((receivedBytes / totalBytes) * 100)) : null;
  return { key: phase === 'downloading' && percent === null ? 'firstStart.phase.starting' : `firstStart.phase.${phase}`, percent };
};
