import type { ErrorKind, TurnOutcome } from '@orc/contracts';

/** Other kinds have an answer of their own: a sign-in, a back-off, a new session. */
const START_KINDS: readonly ErrorKind[] = ['process', 'sandbox', 'other'];

/** More than enough to tell two failures apart, and nothing a long log could slow down. */
const MAX_READ = 4000;
const MAX_SIGNATURE = 300;

/**
 * Equal for two failures with the same cause. Paths, ids, ports, times and exit codes differ from
 * task to task and from start to start, so they are replaced by a mark.
 */
const signatureOf = (kind: ErrorKind, reason: string): string => {
  const words = reason
    .slice(0, MAX_READ)
    .toLowerCase()
    // Paths in quotes first: only there can one contain spaces and still be told from the text.
    .replace(/"[^"\n]*[\\/][^"\n]*"|(?<!\w)'[^'\n]*[\\/][^'\n]*'|`[^`\n]*[\\/][^`\n]*`/g, '<path>')
    .replace(/[^\s"'`]*[\\/][^\s"'`]*/g, '<path>')
    // Every word with a digit in it, with what belongs to a time, a version or an address.
    .replace(/(?<![\w-])[\w-]*\d(?:[\w.,:+-]*\w)?/g, '#')
    // An id of hex digits that happens to have only letters.
    .replace(/\b[a-f]{8,}\b/g, '#')
    // A path with a space in it was taken apart above.
    .replace(/<path>(?:\s*<path>)+/g, '<path>')
    .replace(/\s+/g, ' ')
    .trim();
  return `${kind}: ${words}`.slice(0, MAX_SIGNATURE);
};

/**
 * Whether a turn failed before it really began, which says something about the account, the model
 * or the machine and nothing about the task. The result goes to `Writer.countStartFailure`; null
 * means that this end doesn't count. A turn with output did start, see `clearStartFailures`.
 */
export const startFailure = (end: {
  outcome: TurnOutcome;
  errorKind: ErrorKind | null;
  /** Readable, as in `TurnRecord.reason`. */
  reason: string | null;
  /** The agent wrote something or used a tool. A `session` event or a sign of life isn't output. */
  hadOutput: boolean;
}): { signature: string; reason: string } | null => {
  const kind = end.errorKind ?? 'other';
  if (end.outcome !== 'error' || end.hadOutput || !START_KINDS.includes(kind)) return null;
  const reason = end.reason?.trim() || 'No reason was given';
  return { signature: signatureOf(kind, reason), reason };
};
