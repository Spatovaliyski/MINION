/**
 * The part of the Codex app-server protocol this adapter uses, trimmed by hand from
 * `codex app-server generate-ts` of 0.180.0. Fields that 0.162.1 doesn't send are optional.
 *
 * Another program sends these values, and it may be older or newer than the types. So
 * everything that arrives is `unknown` until one of the readers below has looked at it, and
 * a value nobody knows is ignored instead of breaking the turn.
 */
export type Json = Record<string, unknown>;

export const record = (value: unknown): Json => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {});
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
export const number = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

export type RequestId = string | number;

// Sent by us --------------------------------------------------------------

export interface InitializeParams {
  clientInfo: { name: string; title: string | null; version: string };
  capabilities: { experimentalApi: boolean; requestAttestation: boolean; optOutNotificationMethods: string[] };
}

/** Shared by `thread/start` and `thread/resume`. */
export interface ThreadParams {
  cwd: string;
  model: string | null;
  sandbox: 'read-only' | 'workspace-write' | 'danger-full-access';
  /** `untrusted`: Codex asks before every command, but for some that it knows to only read. */
  approvalPolicy: 'on-request' | 'never' | 'untrusted';
  /** Always sent, because a resumed thread keeps the last one. */
  approvalsReviewer: 'user' | 'auto_review';
  developerInstructions: string;
  config: Json;
}

export interface TurnStartParams {
  threadId: string;
  /** An image as a data URL: a path would be one outside the folder of the turn. */
  input: ({ type: 'text'; text: string; text_elements: [] } | { type: 'image'; url: string })[];
  /** For this turn and the ones after it. */
  effort?: string;
}

export type ApprovalDecision = 'accept' | 'decline';

// Read from Codex ---------------------------------------------------------

export type CodexAccount =
  | { type: 'chatgpt'; email: string | null; plan: string | null; workspace: string | null }
  | { type: 'apiKey' }
  | { type: 'other'; name: string };

/** `account/read`. Null means signed out. Throws on an answer it can't read, which isn't the same. */
export const readAccount = (result: unknown): CodexAccount | null => {
  const { account } = record(result);
  if (account === null) return null;
  const { type, email, planType, workspaceName } = record(account);
  if (type === 'chatgpt') return { type, email: text(email), plan: text(planType), workspace: text(workspaceName) };
  if (type === 'apiKey') return { type };
  if (typeof type === 'string') return { type: 'other', name: type };
  throw new Error('Codex gave an account answer this version of the app does not understand');
};

export interface RateLimitWindow {
  usedPercent: number | null;
  windowDurationMins: number | null;
  /** Unix seconds. */
  resetsAt: number | null;
}
export interface RateLimitSnapshot {
  limitId: string | null;
  limitName: string | null;
  /** The model whose name stands for this limit. */
  normalModelSlug: string | null;
  primary: RateLimitWindow | null;
  secondary: RateLimitWindow | null;
  /** A spending cap set by the workspace. */
  spend: { usedPercent: number; resetsAt: number | null } | null;
}

const readWindow = (value: unknown): RateLimitWindow | null => {
  if (typeof value !== 'object' || value === null) return null;
  const { usedPercent, windowDurationMins, resetsAt } = record(value);
  return { usedPercent: number(usedPercent), windowDurationMins: number(windowDurationMins), resetsAt: number(resetsAt) };
};

export const readSnapshot = (value: unknown): RateLimitSnapshot => {
  const { limitId, limitName, normalModelSlug, primary, secondary, individualLimit } = record(value);
  const cap = record(individualLimit);
  const remaining = cap.limit === 'unlimited' ? null : number(cap.remainingPercent);
  return {
    limitId: text(limitId),
    limitName: text(limitName),
    normalModelSlug: text(normalModelSlug),
    primary: readWindow(primary),
    secondary: readWindow(secondary),
    spend: remaining === null ? null : { usedPercent: 100 - remaining, resetsAt: number(cap.resetsAt) },
  };
};

/** `account/rateLimits/read`. The map holds every limit; older or simpler answers have only the main one. */
export const readSnapshots = (result: unknown): RateLimitSnapshot[] => {
  const { rateLimits, rateLimitsByLimitId } = record(result);
  const byId = Object.entries(record(rateLimitsByLimitId)).map(([id, value]) => {
    const snapshot = readSnapshot(value);
    return { ...snapshot, limitId: snapshot.limitId ?? id };
  });
  return byId.length > 0 ? byId : [readSnapshot(rateLimits)];
};

export interface TurnError {
  message: string;
  /** A name, or an object with the name as its only key. */
  info: string | null;
  httpStatus: number | null;
}

export const readTurnError = (value: unknown): TurnError | null => {
  if (typeof value !== 'object' || value === null) return null;
  const { message, codexErrorInfo } = record(value);
  const [key, inner] = Object.entries(record(codexErrorInfo))[0] ?? [null, null];
  return {
    message: text(message) ?? '',
    info: text(codexErrorInfo) ?? key,
    httpStatus: number(record(inner).httpStatusCode),
  };
};

export interface FileUpdate {
  path: string;
  diff: string | null;
}
export const readChanges = (value: unknown): FileUpdate[] =>
  list(value).flatMap(change => {
    const { path, diff } = record(change);
    return typeof path === 'string' ? [{ path, diff: text(diff) || null }] : [];
  });

export interface ThreadItem {
  type: string;
  id: string;
  fields: Json;
}
export const readItem = (value: unknown): ThreadItem | null => {
  const fields = record(value);
  return typeof fields.type === 'string' && typeof fields.id === 'string' ? { type: fields.type, id: fields.id, fields } : null;
};
