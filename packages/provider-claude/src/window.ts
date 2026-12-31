import type { SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';

/** "claude-x-5-20260101[1m]" and "claude-x-5" are the same model under two names. */
const plain = (model: string): string => model.toLowerCase().replace(/\[.*$/, '').replace(/-\d{8}$/, '');

/**
 * The room of the model that answered last. A result lists every model the session has used, also
 * those of calls on the side, so it has to be found by name. Null when it can't be told which one it is.
 */
export const windowOf = (used: SDKResultMessage['modelUsage'] | undefined, answered: string | null, session: string | null): number | null => {
  const entries = Object.entries(used ?? {});
  // The start of the session names the model that was asked for, which another can have answered for.
  for (const model of [answered, session]) {
    if (model === null) continue;
    const named = entries.filter(([name, use]) => [name, use.canonicalModel].some(other => other !== undefined && plain(other) === plain(model)));
    if (named.length === 0) continue;
    const exact = named.find(([name]) => name.toLowerCase() === session);
    const windows = new Set((exact ? [exact] : named).map(([, use]) => use.contextWindow));
    const [window] = windows;
    return windows.size === 1 && window !== undefined && Number.isSafeInteger(window) && window > 0 ? window : null;
  }
  return null;
};
