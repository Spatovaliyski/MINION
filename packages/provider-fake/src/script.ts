import type { AgentEvent, AgentRole, ErrorKind, Passed, ProviderId, TodoStep, ToolName, TurnAccess, TurnActivity, TurnApprovalDetail, TurnRequest } from '@orc/contracts';

/*
 * Scripts are plain data, except for `next` steps, which work out the following steps while the
 * turn runs. Strings in `text`, `write` and `mcp` steps may hold placeholders: {{cwdName}},
 * {{turnId}}, {{accountId}}, {{provider}}, {{model}}, and {{<saveAs>.<path>}} for the JSON result
 * of an earlier `mcp` step of the same turn. An unknown placeholder fails the turn. Steps that a
 * `next` step returns are taken as they are, because they can contain what other people wrote.
 */

/** Times are relative, so a script stays valid whenever it runs. */
export interface FakeWindow {
  label: string;
  minutes?: number | null;
  usedPct: number | null;
  resetsInMs?: number | null;
  /** Set when it counts only one model family, such as 'opus'. */
  model?: string | null;
}

/** What an agent knows in the middle of a turn. */
export interface FakeContext {
  request: Omit<TurnRequest, 'mcp' | 'signal'>;
  /** Results of earlier `mcp` steps of this turn, by their `saveAs`. */
  saved: ReadonlyMap<string, unknown>;
  /** Lasts as long as the conversation, over resumed turns, but not over a restart. */
  memory: Map<string, unknown>;
  /** A file inside `cwd`. Null when there is none. */
  readFile(path: string): Promise<string | null>;
}

export type FakeStep =
  /** Streams `text` as deltas, then sends the complete block. */
  | { type: 'text'; text: string; chunkSize?: number; chunkDelayMs?: number }
  | { type: 'delay'; ms: number }
  /** Silence, with a sign of life every second. */
  | { type: 'think'; ms: number }
  /** What the agent does, for as long as the steps behind it say nothing else. */
  | { type: 'activity'; activity: TurnActivity }
  /** Decides what to do from what the turn has found out. */
  | { type: 'next'; steps(context: FakeContext): FakeStep[] | Promise<FakeStep[]> }
  /** A tool line only; nothing is executed. `prints`: line by line, over its time. */
  | ({ type: 'tool'; name: string; summary: string; ms?: number; ok?: boolean; prints?: readonly string[] } & Pick<Extract<AgentEvent, { type: 'tool' }>, 'picture' | 'skills'>)
  /** The agent writes its to-do list, as a whole. Nothing happens in a turn that has none (`hasTodo`). */
  | { type: 'todo'; steps: TodoStep[] }
  /** A real call to the server in `request.mcp`. `required` ends the turn as an error when the tool fails. */
  | { type: 'mcp'; tool: ToolName; input: Record<string, unknown>; saveAs?: string; required?: boolean }
  /** A real file inside `cwd`. Refused (tool line with ok: false) in a read-only turn. */
  | { type: 'write'; path: string; content: string }
  /**
   * Skipped as allowed in a `full` turn, unless it is a command in which `checkCommand` finds something. `isRisky`: so does the
   * provider's own check, which otherwise answers in its turns.
   */
  | { type: 'approval'; title: string; detail: TurnApprovalDetail; isRisky?: boolean; allowed?: FakeStep[]; denied?: FakeStep[] }
  | { type: 'quota'; windows: FakeWindow[] }
  /** The following steps end the turn. */
  /** `model`: only this model family is used up. */
  | { type: 'limit'; resetsInMs: number | null; model?: string; text?: string }
  | { type: 'overloaded'; retryAfterMs?: number; text?: string }
  | { type: 'error'; kind?: ErrorKind; text: string }
  /** The provider's program dies: `partialText` stays an unfinished block, the turn ends as `process`. */
  | { type: 'crash'; partialText?: string }
  | { type: 'hang' }
  | { type: 'done'; text: string };

/** All given fields must hold. */
export interface FakeMatch {
  provider?: ProviderId;
  accountId?: string;
  access?: TurnAccess;
  /** A string matches as a substring. */
  prompt?: string | RegExp;
  instructions?: string | RegExp;
  /** Never matches a turn without a chosen model. */
  model?: string | RegExp;
  resume?: boolean;
  /**
   * Worked out from the tools the MCP server offers this token (`create_task` means lead,
   * `submit_result` means worker, `get_board` without either means adviser, only notes and the
   * search means direct), so it does not depend on how prompts are worded.
   */
  role?: AgentRole;
}

export interface FakeScript {
  name: string;
  match?: FakeMatch;
  /** How many turns this script serves before later ones get a turn. Default: no limit. */
  times?: number;
  steps: FakeStep[];
  /** What the agent does when it is told something during its turn, which it reads between two steps. Left out: it reads it and goes on. */
  told?: (message: string) => FakeStep[];
  /** What becomes of what it is told. Default: 'read'. */
  passed?: Passed;
}
