import { z } from 'zod';

/** Every code the daemon can send, with its HTTP status. Closed: the web app translates each one. */
export const ERROR_STATUS = {
  invalid: 400,
  unauthorized: 401,
  /** Wrong host or origin, a `local` route from another device, or a tool this role may not call. */
  forbidden: 403,
  not_found: 404,
  /** Another state than the request assumed, such as a second sign-in or a duplicate name. */
  conflict: 409,
  /** Something newer exists: the head SHA has moved since you looked. */
  stale: 409,
  /** An approval or code that can no longer be used. */
  expired: 409,
  /** Refused while a turn is running. */
  busy: 409,
  illegal_transition: 409,
  /** Well-formed, but a rule forbids it, such as a second subscription for one role. */
  rule_broken: 422,
  dependency_cycle: 422,
  too_many_requests: 429,
  internal: 500,
  /** A program is missing or a feature isn't available yet. */
  unavailable: 503,
} as const;

export const wireErrorCodeSchema = z.enum(Object.keys(ERROR_STATUS) as [WireErrorCode, ...WireErrorCode[]]);
export type WireErrorCode = keyof typeof ERROR_STATUS;

/** `offline` is made by the client when the daemon can't be reached. It is never sent. */
export type ErrorCode = WireErrorCode | 'offline';

export const errorBodySchema = z.object({
  error: z.object({
    code: wireErrorCodeSchema,
    /** Plain English, safe to show. Never contains tokens or file contents. */
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ErrorBody = z.infer<typeof errorBodySchema>;

/** The details of a refused `addProject` or first commit, so that the page can say what to do about it. */
export const addProjectProblemSchema = z.object({
  reason: z.enum([
    'not_absolute',
    'no_folder',
    'no_repository',
    'no_commit',
    'no_branch',
    'runs_app',
    // Only for a first commit: there is a repository already, the folder holds more than a project,
    // or too many files, or other ones than were shown, or Git could not make it.
    'has_repository',
    'private_folder',
    'too_many',
    'changed',
    'commit_failed',
  ]),
  /** Full paths of repositories inside the folder, when it isn't one itself. */
  repositories: z.array(z.string()),
  /** What went wrong with a first commit, without secrets. */
  detail: z.string().optional(),
});
export type AddProjectProblem = z.infer<typeof addProjectProblemSchema>;

/** Throw this for every expected failure. Anything else is reported as `internal` without its message. */
export class OrcError extends Error {
  readonly code: ErrorCode;
  readonly details: unknown;

  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'OrcError';
    this.code = code;
    this.details = details;
  }
}
