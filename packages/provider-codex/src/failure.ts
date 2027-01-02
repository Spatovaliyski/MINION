import type { ErrorKind, TurnActivity } from '@orc/contracts';
import type { TurnError } from './protocol.ts';
import { RpcError } from './rpc.ts';

export type Failure = { outcome: 'limit'; text: string } | { outcome: 'error'; kind: ErrorKind; text: string };

/** Used up: only a reset or the owner changes it. A plain 429 isn't here, because it passes in seconds. */
const LIMITS = new Set([
  'usageLimitExceeded',
  'sessionBudgetExceeded',
  'apiKeySpendLimitExceeded',
  'projectSpendLimitExceeded',
  'organizationSpendLimitExceeded',
  'gatewaySpendLimitExceeded',
]);

const KINDS: Record<string, ErrorKind> = {
  unauthorized: 'auth',
  serverOverloaded: 'overloaded',
  rateLimitExceeded: 'overloaded',
  flexUnavailable: 'overloaded',
  policyCapacityUnavailable: 'overloaded',
  internalServerError: 'overloaded',
  contextWindowExceeded: 'context_full',
  sandboxError: 'sandbox',
};

/** These carry the HTTP status, if there was one. Without a status the network itself failed. */
const CONNECTION = new Set(['httpConnectionFailed', 'responseStreamConnectionFailed', 'responseStreamDisconnected', 'responseTooManyFailedAttempts']);

const kindOf = ({ info, httpStatus }: TurnError): ErrorKind => {
  if (info === null) return 'other';
  if (!CONNECTION.has(info)) return KINDS[info] ?? 'other';
  if (httpStatus === 401) return 'auth';
  // Neither the task nor the agent is at fault, so waiting is the right answer.
  return httpStatus === null || httpStatus === 408 || httpStatus === 429 || httpStatus >= 500 ? 'overloaded' : 'other';
};

export const turnFailure = (error: TurnError | null): Failure => {
  if (!error) return { outcome: 'error', kind: 'other', text: 'Codex ended the turn with an error it did not explain.' };
  const text = error.message.trim() || `Codex ended the turn with an error (${error.info ?? 'no details'}).`;
  return error.info !== null && LIMITS.has(error.info) ? { outcome: 'limit', text } : { outcome: 'error', kind: kindOf(error), text };
};

/** Why it tries again by itself. */
export const retryReason = (error: TurnError | null): Extract<TurnActivity, { kind: 'retrying' }>['why'] => {
  if (!error || error.info === null) return 'other';
  if (error.httpStatus === 429 || error.info === 'rateLimitExceeded') return 'limit';
  if (CONNECTION.has(error.info)) return error.httpStatus === null ? 'network' : 'server';
  return error.info === 'internalServerError' ? 'server' : KINDS[error.info] === 'overloaded' ? 'overloaded' : 'other';
};

/** Codex's own answer when it has more requests than it can take. */
const SERVER_BUSY = -32001;

/**
 * The conversation is gone, or the file that holds it is: empty, or damaged at its beginning.
 * Codex itself skips damage further down.
 */
const NO_CONVERSATION = /no rollout found|invalid (?:session|thread) id|thread not found|rollout at .* (?:is empty|does not start with session metadata)/is;

/** For a call that failed before or while a turn was started. */
export const callFailure = (error: unknown): Failure => {
  const text = error instanceof Error ? error.message : String(error);
  if (!(error instanceof RpcError)) return { outcome: 'error', kind: 'process', text };
  if (typeof error.code !== 'number') return { outcome: 'error', kind: 'process', text };
  if (error.code === SERVER_BUSY) return { outcome: 'error', kind: 'overloaded', text };
  // Codex uses one code for every refusal, so only the text tells them apart.
  if (NO_CONVERSATION.test(text)) return { outcome: 'error', kind: 'session_lost', text };
  if (/required MCP servers failed/i.test(text)) {
    return { outcome: 'error', kind: 'other', text: 'Codex could not connect to MINION, so the agent would have had no tools.' };
  }
  return { outcome: 'error', kind: 'other', text };
};
