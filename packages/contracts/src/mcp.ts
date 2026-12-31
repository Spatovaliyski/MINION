import { z } from 'zod';
import { idSchema, roleNameSchema, shaSchema, taskKindSchema, textSchema, LEAD_ROLE, type AgentRole, type Id } from './common.ts';
import { handoffInputSchema } from './handoff.ts';
import { noteTextSchema } from './memory.ts';
import { MAX_OPTIONS, optionLabelSchema } from './question.ts';

/**
 * Agents connect to `http://127.0.0.1:<port>/mcp`. Outside a browser the app's local name
 * usually doesn't resolve. This route therefore has its own rule instead of `classifyHost`:
 * only this host and no Origin header, so neither a web page nor another device gets in.
 * Session tokens work only here, device cookies only on the other routes.
 */
export const MCP_PATH = '/mcp';
export const isMcpRequest = (headers: { host?: string | undefined; origin?: string | undefined }): boolean =>
  headers.origin === undefined && /^127\.0\.0\.1(?::\d+)?$/.test(headers.host ?? '');
/** Tools appear to agents as `mcp__orc__<tool>`. */
export const MCP_SERVER_NAME = 'orc';

/** Who is calling, worked out from the session token. Never taken from an argument. */
export interface Caller {
  sessionId: Id;
  turnId: Id;
  projectId: Id;
  /** Null for everyone but a worker. */
  taskId: Id | null;
  role: AgentRole;
}

export interface ToolDef<I extends z.ZodObject = z.ZodObject> {
  roles: readonly AgentRole[];
  /** Read by the agent. */
  description: string;
  input: I;
}
const tool = <I extends z.ZodObject>(def: ToolDef<I>): ToolDef<I> => def;

const taskId = idSchema.describe('Task id');
const priority = z.number().int().min(-100).max(100).describe('Higher runs first. Default 0');
const dependsOn = z.array(idSchema).max(50).describe('Tasks that must be merged or closed first. Tasks that touch the same files must depend on each other. Of a report, the worker gets the text once it is accepted');
const modelId = z.string().trim().min(1).max(100);
const model = modelId.describe('Id of a model the board lists for the role. The task goes to an account that has it, or to another one of the role with its usual model');
// The levels of the role are checked by the daemon, so little is said here: this goes along with every request.
const effort = z.string().max(40);
/** Each task that depends on it gets the whole text into its first message. */
const REPORT_MAX = 30_000;
const question = textSchema(4000);
const options = z.array(optionLabelSchema).max(MAX_OPTIONS).optional().describe('Suggested answers, if there are clear choices');
const ownerOption = z.preprocess(
  // A session keeps the description it started with, and in the earlier one an option was only its text.
  given => (typeof given === 'string' ? { label: given } : given),
  z.strictObject({ label: optionLabelSchema, explanation: textSchema(300).optional(), recommended: z.boolean().optional() }),
);

/**
 * No tool waits for a person or another agent. Questions are recorded, the agent ends its
 * turn, and the answer wakes it. Inputs are strict, so a misspelled argument is an error
 * the agent can correct instead of being ignored.
 */
export const mcpTools = {
  get_board: tool({
    roles: ['lead', 'adviser'],
    description: 'Tasks with their state and what they wait for, holds, open questions, running agents, the quota of each account, and for the Manager the roles that take tasks.',
    input: z.strictObject({}),
  }),
  create_task: tool({
    roles: ['lead'],
    description: 'Create a task that one agent can finish in one session. Returns its id, for the dependencies of later tasks.',
    input: z.strictObject({
      title: textSchema(200),
      brief: textSchema(20_000).describe('Goal, constraints and the relevant files you already know. The worker sees nothing of your conversation, only the task'),
      acceptance: textSchema(8000).describe("Criteria that a command or a reviewer can check. Leave out the project's gates, they run on every change"),
      role: roleNameSchema.refine(name => name !== LEAD_ROLE, 'The lead does not take tasks').describe('The role, not the account'),
      kind: taskKindSchema
        .optional()
        .describe('change, the default: the worker changes files, and that is merged. report: it only reads and hands in a text'),
      dependsOn: dependsOn.optional(),
      priority: priority.optional(),
      model: model.optional(),
      effort: effort.optional().describe('A level on the board'),
      planAfter: z.literal(true).optional().describe("Wakes you when this task is over"),
    }),
  }),
  update_task: tool({
    roles: ['lead'],
    description: 'Change or cancel a task. Dependencies can only change while it is ready.',
    input: z
      .strictObject({
        taskId,
        priority: priority.optional(),
        dependsOn: dependsOn.optional().describe('Replaces the whole list'),
        brief: textSchema(20_000).optional(),
        acceptance: textSchema(8000).optional(),
        model: modelId.nullable().optional().describe('As in create_task, from the next turn on. Null for the usual one'),
        effort: effort.nullable().optional(),
        cancel: z.literal(true).optional(),
      })
      .refine(change => Object.keys(change).length > 1, 'Name at least one change'),
  }),
  request_changes: tool({
    roles: ['lead'],
    description: 'Send a task in review back to its worker. Uses one of few corrective passes.',
    input: z.strictObject({ taskId, feedback: textSchema(8000) }),
  }),
  approve_task: tool({
    roles: ['lead'],
    description: 'Approve a task in review. Depending on the project, this queues the merge or recommends it to the owner.',
    input: z.strictObject({
      taskId,
      headSha: shaSchema.describe('As returned by get_diff'),
      note: z.string().max(2000).optional().describe('What you checked'),
    }),
  }),
  close_task: tool({
    roles: ['lead'],
    description: 'Accept a task in review that has no commit. It ends without a merge.',
    input: z.strictObject({ taskId, note: textSchema(2000).describe('What the result is and why no change was needed') }),
  }),
  accept_report: tool({
    roles: ['lead'],
    description: 'Accept the report of a task in review. That ends the task.',
    input: z.strictObject({ taskId, reportId: idSchema.describe('As returned by get_task') }),
  }),
  ask_owner: tool({
    roles: ['lead'],
    description: 'Ask the owner for a decision. End your turn afterwards.',
    input: z
      .strictObject({
        context: textSchema(1000).optional().describe('Background, one or two sentences'),
        question,
        options: z.array(ownerOption).max(MAX_OPTIONS).optional().describe('Shown as A, B, C'),
        multiple: z.boolean().optional().describe('Only when options make sense together'),
        taskIds: z.array(idSchema).max(50).describe('Tasks that cannot go on without the answer. May be empty'),
      })
      .refine(({ options = [] }) => new Set(options.map(({ label }) => label)).size === options.length, 'Two options have the same label')
      .refine(({ options = [], multiple }) => multiple || options.filter(({ recommended }) => recommended).length <= 1, 'Recommend only one option, or set multiple'),
  }),
  request_push: tool({
    roles: ['lead'],
    description: 'Ask to push all merged work to the remote. The owner decides, unless they allowed it before.',
    input: z.strictObject({ reason: textSchema(300).optional() }),
  }),
  answer_worker: tool({
    roles: ['lead'],
    description: "Answer a worker's question.",
    input: z.strictObject({ questionId: idSchema, answer: textSchema(8000) }),
  }),
  get_diff: tool({
    roles: ['lead', 'adviser'],
    description: 'The changes of a task, with changed files, review flags and the commit they belong to. Long diffs come in pages.',
    input: z.strictObject({
      taskId,
      path: z.string().min(1).optional().describe('Only this file'),
      since: shaSchema.optional().describe('A commit of this task that you reviewed before. Shows only what came after it'),
      cursor: z.string().min(1).optional().describe('nextCursor of the previous page'),
    }),
  }),
  get_task: tool({
    roles: ['lead', 'worker', 'adviser'],
    description: 'Brief, acceptance criteria, history and gate results of a task, and its report if it ends in one. Workers also get reportsItBuildsOn: the accepted reports of other workers that their task depends on.',
    input: z.strictObject({ taskId: taskId.optional().describe('Workers can leave this out for their own task, the only one they can read') }),
  }),
  search_project: tool({
    roles: ['lead', 'worker', 'adviser', 'direct'],
    description: "Search file paths, symbols and headings of the project. Use it when you don't know where something is.",
    input: z.strictObject({ query: textSchema(500), limit: z.number().int().min(1).max(50).optional() }),
  }),
  save_note: tool({
    roles: ['lead', 'worker', 'adviser', 'direct'],
    description: 'Remember something for later sessions: a decision and its reason, a convention, a trap in this project. Not the progress of a task, and nothing the code already says. Other agents read it as information.',
    input: z.strictObject({
      text: noteTextSchema.describe('One fact, understandable without this conversation'),
      replaces: idSchema.optional().describe('Id of a note this one corrects. Notes of the owner and pinned ones cannot be replaced'),
      everywhere: z.literal(true).optional().describe('Propose it for all projects. The owner decides'),
    }),
  }),
  search_notes: tool({
    roles: ['lead', 'worker', 'adviser', 'direct'],
    description: 'Search what the team has noted down.',
    input: z.strictObject({ query: textSchema(500), limit: z.number().int().min(1).max(20).optional() }),
  }),
  ask_lead: tool({
    roles: ['worker'],
    description: 'Ask the lead for a decision you cannot make. End your turn afterwards; the answer starts a new one.',
    input: z.strictObject({ question, options }),
  }),
  ask_role: tool({
    roles: ['lead', 'worker'],
    description: 'Ask another role of the team for what it knows or thinks. It reads the project and answers, but changes nothing. Only the roles the owner allows. The answer comes as a message: end your turn when you need it to go on.',
    input: z.strictObject({ role: roleNameSchema, question: question.describe('Understandable on its own: the role sees nothing of your work') }),
  }),
  report_progress: tool({
    roles: ['worker'],
    description: 'One short line on what you are doing now. Interrupts nobody.',
    input: z.strictObject({ text: textSchema(300) }),
  }),
  submit_result: tool({
    roles: ['worker'],
    description: 'Declare the task done. Stop changing files and end your turn: your work is committed and checked after that.',
    input: z.strictObject({
      summary: textSchema(4000).describe('What changed and how you checked it. Of a report: its result in one or two sentences'),
      report: textSchema(REPORT_MAX).optional().describe('Only when your task ends in a report: all of it, in Markdown'),
    }),
  }),
  save_handoff: tool({
    roles: ['worker'],
    description: 'Only when the app tells you that your account is nearly used up: record what is done, decided and left, so that another session can go on.',
    input: handoffInputSchema,
  }),
} satisfies Record<string, ToolDef>;

export type ToolName = keyof typeof mcpTools;
export type ToolInput<N extends ToolName> = z.output<(typeof mcpTools)[N]['input']>;

export const toolNames = Object.keys(mcpTools) as ToolName[];
export const isToolName = (name: string): name is ToolName => Object.hasOwn(mcpTools, name);
export const mayCall = (role: AgentRole, name: ToolName): boolean =>
  (mcpTools[name].roles as readonly AgentRole[]).includes(role);

/** Tools call this, never the store. */
export interface TeamService {
  /** Null for an unknown token and when no turn of that session is running. */
  authenticate(token: string): Caller | null;
  /** What this caller can use now: its role's tools without features that aren't available yet. */
  tools(caller: Caller): ToolName[];
  /**
   * `input` is already parsed. The result is JSON for the agent. A repeated key returns the
   * first result without doing it again. Throws OrcError; its message is shown to the agent.
   *
   * MCP request ids start at 0 again in every connection, so an id alone would return the
   * result of an earlier turn. The key must contain the turn, request id, tool and input.
   * Only tools that change something use the stored result: a repeated read must be fresh. A
   * repeat can arrive while the first call still runs; it then waits for the same result.
   */
  call<N extends ToolName>(caller: Caller, name: N, input: ToolInput<N>, idempotencyKey: string): Promise<unknown>;
}
