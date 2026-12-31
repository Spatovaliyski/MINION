import { setTimeout as sleep } from 'node:timers/promises';
import type { Platform, ProviderId } from '@orc/contracts';

const STEPS = 30;
const STEP_MS = 100;
/** Older than the one on offer, so that the demo has something to update. */
const OLDER_CLAUDE = '2.1.340';

/**
 * The demo shows installing and updating, but must not touch the owner's programs. So one agent is
 * there in an older version, the other one is missing, and an install only takes a moment.
 */
export const withDemoPrograms = (platform: Platform, stepMs = STEP_MS): Platform => {
  const versions = new Map<ProviderId, string>([['claude', OLDER_CLAUDE]]);
  return {
    ...platform,
    findProgram: async (name, chosen) => {
      if (name !== 'claude' && name !== 'codex') return platform.findProgram(name, chosen);
      const version = versions.get(name);
      return version === undefined ? null : { path: `${name} (demo)`, version, source: 'own' };
    },
    installAgent: async (name, { signal, onProgress }) => {
      const { version, downloadBytes } = platform.agentPackage(name)!;
      for (let step = 1; step <= STEPS && !signal.aborted; step++) {
        await sleep(stepMs);
        onProgress('downloading', Math.round((downloadBytes * step) / STEPS));
      }
      if (signal.aborted) return { ok: false, problem: 'failed', detail: null };
      versions.set(name, version);
      return { ok: true };
    },
    removeAgent: async name => void versions.delete(name),
    tidyAgents: async () => {},
  };
};
