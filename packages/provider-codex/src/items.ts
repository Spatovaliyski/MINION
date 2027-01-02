import { isAbsolute, relative } from 'node:path';
import { MCP_SERVER_NAME, skillOfPath, type AgentEvent, type SeenPicture, type TurnApprovalDetail } from '@orc/contracts';
import { list, readChanges, record, text, type Json, type ThreadItem } from './protocol.ts';

const SUMMARY_LENGTH = 200;

const oneLine = (value: string): string => {
  const line = value.trim().split(/\r?\n/, 1)[0] ?? '';
  return line.length > SUMMARY_LENGTH ? `${line.slice(0, SUMMARY_LENGTH - 1)}…` : line;
};

const shorten = (path: string, cwd: string): string => {
  if (!isAbsolute(path)) return path.replaceAll('\\', '/');
  const inside = relative(cwd, path);
  return inside === '' || inside.startsWith('..') || isAbsolute(inside) ? path : inside.replaceAll('\\', '/');
};

/** Codex reports the command inside its shell call. The bare command reads better, if there is exactly one. */
const bareCommand = (fields: Json): string => {
  const actions = list(fields.commandActions);
  return (actions.length === 1 ? text(record(actions[0]).command) : null) ?? text(fields.command) ?? '';
};

/** The tools of MINION that answer with pictures, of which the chat shows the first. */
const isLook = ({ server, tool }: Json): boolean => server === MCP_SERVER_NAME && (tool === 'look_at_page' || tool === 'see_video');
/** The page, or the stretch of the video. */
const lookedAt = (args: Json): string => text(args.address) ?? [text(args.from), text(args.to)].filter(Boolean).join(' – ');

/** Null for items that aren't tools, and for kinds this version doesn't know. */
export const toolOf = (item: ThreadItem, cwd: string): { name: string; summary: string } | null => {
  const { type, fields } = item;
  switch (type) {
    case 'commandExecution':
      return { name: 'shell', summary: oneLine(bareCommand(fields)) };
    case 'fileChange':
      return { name: 'apply_patch', summary: oneLine(readChanges(fields.changes).map(({ path }) => shorten(path, cwd)).join(', ')) };
    case 'mcpToolCall':
      return { name: `mcp__${text(fields.server) ?? 'unknown'}__${text(fields.tool) ?? 'unknown'}`, summary: isLook(fields) ? oneLine(lookedAt(record(fields.arguments))) : '' };
    case 'dynamicToolCall':
      return { name: text(fields.tool) ?? 'tool', summary: '' };
    case 'webSearch':
      return { name: 'web_search', summary: oneLine(text(fields.query) ?? '') };
    case 'imageView':
      return { name: 'view_image', summary: oneLine(shorten(text(fields.path) ?? '', cwd)) };
    default:
      return null;
  }
};

/** Codex reports these under its own name. They only look at the servers a turn has, which is ours. */
const BUILT_IN = new Set(['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource']);

/** The name of an MCP tool that isn't ours. Codex says that it runs, but doesn't ask, so it can only be stopped. */
export const foreignTool = (item: ThreadItem): string | null => {
  if (item.type !== 'mcpToolCall' || item.fields.server === MCP_SERVER_NAME) return null;
  if (item.fields.server === 'codex' && BUILT_IN.has(text(item.fields.tool) ?? '')) return null;
  return `mcp__${text(item.fields.server) ?? 'unknown'}__${text(item.fields.tool) ?? 'unknown'}`;
};

/** All that a turn without tools has a use for. */
const WORDS = new Set(['userMessage', 'agentMessage', 'reasoning', 'plan']);

/** For a turn without tools: a kind that this version doesn't know may be a new tool, so it counts as one. */
const strictToolOf = (item: ThreadItem, cwd: string): { name: string; summary: string } | null =>
  WORDS.has(item.type) ? null : (toolOf(item, cwd) ?? { name: item.type, summary: '' });

/** The name of any tool, for a turn that must not use one. */
export const anyTool = (item: ThreadItem, cwd: string): string | null => strictToolOf(item, cwd)?.name ?? null;

export const toolEvent = (item: ThreadItem, cwd: string, phase: 'start' | 'end', ok?: boolean, hasNoTools = false): AgentEvent | null => {
  const tool = hasNoTools ? strictToolOf(item, cwd) : toolOf(item, cwd);
  if (!tool) return null;
  const event = { type: 'tool', callId: item.id, ...tool, phase } as const;
  if (phase === 'start') return event;
  const isOk = ok ?? succeeded(item);
  const output = outputOf(item, isOk);
  return { ...event, ok: isOk, ...(isOk && whatWasRead(item)), ...(output && { output }) };
};

/**
 * What the owner wants to know of what was read: a picture, of which Codex only says where it lies, or the
 * instructions of skills. Codex uses a skill by reading its file with a command, and names the files a command reads.
 */
const whatWasRead = ({ type, fields }: ThreadItem): { picture?: SeenPicture; skills?: string[] } => {
  const path = type === 'imageView' ? text(fields.path) : null;
  if (path) return { picture: { path } };
  const data = type === 'mcpToolCall' && isLook(fields) ? text(list(record(fields.result).content).map(record).find(part => part.type === 'image')?.data) : null;
  if (data) return { picture: { data } };
  if (type !== 'commandExecution') return {};
  const read = list(fields.commandActions).map(record).filter(action => action.type === 'read');
  const skills = read.flatMap(action => skillOfPath(text(action.path) ?? '') ?? []);
  return skills.length > 0 ? { skills } : {};
};

/** What a command printed, or why another tool failed. */
const outputOf = ({ type, fields }: ThreadItem, isOk: boolean): string =>
  (type === 'commandExecution' ? text(fields.aggregatedOutput) : isOk ? null : text(record(fields.error).message)) ?? '';

const succeeded = ({ fields }: ThreadItem): boolean => {
  const { status, success, error } = fields;
  return status !== 'failed' && status !== 'declined' && success !== false && (error === null || error === undefined);
};

/**
 * What a request to run one plain command can contain. The last three only describe it or offer
 * answers that are never given here. Anything else asks for more, such as `additionalPermissions`,
 * is about a part of a command (`approvalId`), or is new and unknown.
 */
const PLAIN_COMMAND = new Set([
  'kind', 'threadId', 'turnId', 'itemId', 'startedAtMs', 'environmentId', 'reason', 'command', 'cwd',
  'commandActions', 'proposedExecpolicyAmendment', 'availableDecisions',
]);

const isPlainCommand = (params: Json): boolean =>
  params.kind === 'command' &&
  isAbsolute(text(params.cwd) ?? '') &&
  // This computer. Codex can also run commands on others.
  (params.environmentId ?? 'local') === 'local' &&
  Object.entries(params).every(([name, value]) => PLAIN_COMMAND.has(name) || value === null || value === undefined);

/** What the owner sees when Codex asks. The full command, never a shortened one: it is what will run. */
export const commandApproval = (params: Json): { title: string; detail: TurnApprovalDetail } => {
  const reason = text(params.reason);
  const because = reason ? `: ${oneLine(reason)}` : '';
  const { host, protocol } = record(params.networkApprovalContext);
  if (typeof host === 'string') {
    return { title: `Codex asks for network access${because}`, detail: { kind: 'tool', name: 'network', input: { host, protocol, command: params.command ?? null } } };
  }
  const action = params.kind === 'writeStdin' ? 'type into a running command' : 'run a command';
  const command = text(params.command);
  const title = `Codex asks to ${action}${because}`;
  // Without the command nobody can judge the request, so show everything that came with it.
  return command === null
    ? { title, detail: { kind: 'tool', name: 'shell', input: params } }
    : { title, detail: { kind: 'command', command, cwd: text(params.cwd), ...(isPlainCommand(params) ? { shell: 'codex' as const } : {}), ...(reason ? { says: reason } : {}) } };
};

/** The request itself names no file. They are in the item it belongs to. */
export const fileApproval = (params: Json, item: ThreadItem | undefined): { title: string; detail: TurnApprovalDetail } | null => {
  const files = readChanges(item?.fields.changes);
  const folder = text(params.grantRoot);
  if (files.length === 0 && folder === null) return null;
  const reason = text(params.reason);
  const scope = folder === null ? '' : ` and to write in ${folder} from now on`;
  return { title: `Codex asks to change files${scope}${reason ? `: ${oneLine(reason)}` : ''}`, detail: { kind: 'file_change', files } };
};
