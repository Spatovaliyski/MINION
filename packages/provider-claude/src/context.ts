import { isAbsolute, relative } from 'node:path';
import type { ContextPart, ContextUse } from '@orc/contracts';
import { count } from './tokens.ts';

export type ContextReading = Required<Pick<ContextUse, 'parts'>> & Pick<ContextUse, 'compactAt'> & { used: number; window: number };
type Item = NonNullable<ContextPart['items']>[number];

/** Names of tools, skills and files come from outside, so neither their number nor their length is trusted. */
const MAX_PARTS = 30;
const MAX_ITEMS = 50;
const MAX_NAME = 80;

const KINDS: readonly unknown[] = ['used', 'free', 'buffer', 'deferred'] satisfies ContextPart['kind'][];
const isKind = (kind: unknown): kind is ContextPart['kind'] => KINDS.includes(kind);

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(record) : []);
const nameOf = (value: unknown): string => {
  const name = typeof value === 'string' ? value.replace(/\p{C}+/gu, ' ').trim() : '';
  return name.length > MAX_NAME ? `${name.slice(0, MAX_NAME - 1)}…` : name;
};

/** Enough to tell the files apart, without the folders of the owner's computer. */
const shortPath = (path: unknown, cwd: string): string => {
  if (typeof path !== 'string') return '';
  const inside = isAbsolute(path) ? relative(cwd, path) : path;
  if (!inside.startsWith('..') && !isAbsolute(inside)) return inside.replaceAll('\\', '/');
  return ['…', ...path.split(/[\\/]+/).filter(Boolean).slice(-2)].join('/');
};

/** "mcp__orc__get_board" of the server "orc" is "orc: get_board". */
const mcpName = ({ name, serverName }: Record<string, unknown>): string => {
  const [, server = '', tool = ''] = /^mcp__(.+?)__(.+)$/s.exec(String(name)) ?? [];
  return tool === '' ? nameOf(name) : nameOf(`${typeof serverName === 'string' ? serverName : server}: ${tool}`);
};

/** The single things of a part, by its id. Never what a message contains. */
const itemsOf = (answer: Record<string, unknown>, cwd: string): Record<string, Item[]> => {
  const items = (rows: Record<string, unknown>[], name: (row: Record<string, unknown>) => string): Item[] =>
    rows.map(row => ({ name: nameOf(name(row)), size: count(row.tokens) })).filter(item => item.name !== '');
  const named = (row: Record<string, unknown>) => nameOf(row.name);
  const mcp = list(answer.mcpTools);
  const deferred = list(answer.deferredBuiltinTools);
  return {
    mcp_tools: items(mcp.filter(({ isLoaded }) => isLoaded !== false), mcpName),
    mcp_tools_deferred: items(mcp.filter(({ isLoaded }) => isLoaded === false), mcpName),
    system_tools: items(list(answer.systemTools), named),
    system_tools_deferred: items(deferred.filter(({ isLoaded }) => isLoaded !== true), named),
    memory_files: items(list(answer.memoryFiles), ({ path }) => shortPath(path, cwd)),
    skills: items(list(record(answer.skills).skillFrontmatter), named),
  };
};

/**
 * What Claude Code says about the conversation. Null when it is anything else than expected, as from another
 * version: then only the total is shown. Tells the parts apart by `id` and `kind`, never by the English name.
 */
export const readContext = (value: unknown, cwd: string): ContextReading | null => {
  const answer = record(value);
  const [used, window] = [count(answer.totalTokens), count(answer.maxTokens)];
  const rows = list(answer.categories);
  if (used === 0 || window === 0 || rows.length === 0 || rows.length > MAX_PARTS || !rows.every(({ kind }) => isKind(kind))) return null;

  const items = new Map(Object.entries(itemsOf(answer, cwd)));
  const parts = rows.flatMap((row): ContextPart[] => {
    const size = count(row.tokens);
    const id = nameOf(row.id) || null;
    if (size === 0 && row.kind !== 'free') return [];
    const all = items.get(id ?? '') ?? [];
    return [
      {
        id,
        kind: row.kind as ContextPart['kind'],
        name: nameOf(row.name),
        size,
        ...(all.length > 0 && { items: all.toSorted((a, b) => b.size - a.size).slice(0, MAX_ITEMS), itemCount: all.length }),
      },
    ];
  });
  const compactAt = answer.isAutoCompactEnabled === true ? count(answer.autoCompactThreshold) : 0;
  return { used, window, parts, ...(compactAt > 0 && { compactAt }) };
};
