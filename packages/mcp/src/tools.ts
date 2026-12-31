import { createHash, randomUUID } from 'node:crypto';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { APP_NAME, isToolName, mayCall, mcpTools, OrcError, type Caller, type TeamService, type ToolInput, type ToolName } from '@orc/contracts';
import { z } from 'zod';

const READS: ReadonlySet<ToolName> = new Set<ToolName>(['get_board', 'get_task', 'get_diff', 'search_project', 'search_notes']);

/** Changes nothing, so a repeat must be answered afresh and its result is never stored. */
export const isReadTool = (name: ToolName): boolean => READS.has(name);

/** The service may only narrow a role's tools: the role rule holds even if it doesn't. */
const available = (team: TeamService, caller: Caller): ToolName[] =>
  team.tools(caller).filter(name => mayCall(caller.role, name));

export const listTools = (team: TeamService, caller: Caller): Tool[] =>
  available(team, caller).map(name => ({
    name,
    description: mcpTools[name].description,
    // `input`: what the agent has to send, not what parsing makes of it.
    inputSchema: z.toJSONSchema(mcpTools[name].input, { io: 'input' }) as Tool['inputSchema'],
    // Lets a client run these side by side.
    ...(isReadTool(name) ? { annotations: { readOnlyHint: true } } : {}),
  }));

const sortKeys = (_key: string, value: unknown): unknown =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
    : value;

/**
 * Turn, tool, request id and input, as TeamService requires. The last two are hashed: an input
 * can be hundreds of kilobytes, and the key is stored and indexed. JSON keeps 1 and "1" apart.
 * A read gets a key that never comes back, so that no stored result can answer it.
 */
const idempotencyKey = (caller: Caller, name: ToolName, requestId: string | number, input: unknown): string =>
  `${caller.turnId}:${name}:${isReadTool(name) ? randomUUID() : createHash('sha256').update(JSON.stringify([requestId, input], sortKeys)).digest('hex')}`;

const describeIssues = (error: z.ZodError): string =>
  error.issues
    .slice(0, 10)
    .map(issue => `${issue.path.join('.') || 'arguments'}: ${issue.message}`)
    .join('; ');

/**
 * Tools never wait for anyone, so a call that takes this long is stuck. The agent gets an
 * answer it can read before its client gives up (Claude Code does so after 60 s).
 */
const withDeadline = async <T>(work: Promise<T>, ms: number): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new OrcError('unavailable', `${APP_NAME} did not answer in time. The action may still happen.`)),
      ms,
    );
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
};

export interface ToolRequest {
  team: TeamService;
  caller: Caller;
  name: string;
  args: unknown;
  requestId: string | number;
  timeoutMs: number;
}

/** Returns the JSON text for the agent. Throws OrcError for everything the agent may read. */
export const runTool = async ({ team, caller, name, args, requestId, timeoutMs }: ToolRequest): Promise<string> => {
  if (!isToolName(name)) throw new OrcError('not_found', 'There is no tool with that name.');
  const allowed = available(team, caller);
  if (!allowed.includes(name)) {
    throw new OrcError('forbidden', `You can't use ${name} now. Your tools: ${allowed.join(', ') || 'none'}.`);
  }
  const parsed = mcpTools[name].input.safeParse(args ?? {});
  if (!parsed.success) throw new OrcError('invalid', `Invalid arguments for ${name}. ${describeIssues(parsed.error)}`);
  const input = parsed.data as ToolInput<typeof name>;
  const key = idempotencyKey(caller, name, requestId, input);
  const result = await withDeadline(team.call(caller, name, input, key), timeoutMs);
  return JSON.stringify(result) ?? 'null';
};
