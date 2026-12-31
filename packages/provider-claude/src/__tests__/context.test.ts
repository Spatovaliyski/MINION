import { describe, expect, it } from 'vitest';
import { contextPartSchema } from '@orc/contracts';
import { readContext } from '../context.ts';

// As Claude Code 2.1.358 answered with a pretend model, with shorter lists.
const answer = {
  categories: [
    { id: 'system_prompt', name: 'System prompt', tokens: 1564, color: 'promptBorder', kind: 'used' },
    { id: 'mcp_tools', name: 'MCP tools', tokens: 382, color: 'cyan', kind: 'used' },
    { id: 'mcp_tools_deferred', name: 'MCP tools (deferred)', tokens: 100, color: 'inactive', isDeferred: true, kind: 'deferred' },
    { id: 'memory_files', name: 'Memory files', tokens: 273, color: 'claude', kind: 'used' },
    { id: 'skills', name: 'Skills', tokens: 0, color: 'warning', kind: 'used' },
    { id: 'messages', name: 'Messages', tokens: 18_791, color: 'purple', kind: 'used' },
    { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 33_000, color: 'inactive', kind: 'buffer' },
    { id: 'free_space', name: 'Free space', tokens: 345_990, color: 'promptBorder', kind: 'free' },
  ],
  totalTokens: 21_010, maxTokens: 400_000, rawMaxTokens: 400_000, percentage: 5, gridRows: [], model: 'claude-opus-5-6',
  memoryFiles: [{ path: '/work/docs/CLAUDE.md', type: 'Project', tokens: 13 }, { path: '/home/someone/secret-client/.claude/CLAUDE.md', type: 'User', tokens: 260 }],
  mcpTools: [
    { name: 'mcp__orc__save_note', serverName: 'orc', tokens: 127, isLoaded: true },
    { name: 'mcp__orc__create_task', serverName: 'orc', tokens: 255, isLoaded: true },
    { name: 'mcp__mail__send', serverName: 'mail', tokens: 100, isLoaded: false },
  ],
  agents: [], autoCompactThreshold: 367_000, isAutoCompactEnabled: true,
  messageBreakdown: { userMessageTokens: 7, toolCallsByType: [{ name: 'Bash', callTokens: 1, resultTokens: 2 }] },
};
const partOf = (value: object, id: string | null) => readContext(value, '/work')?.parts?.find(part => part.id === id);

describe('what fills a conversation', () => {
  it('has the total, the room and each part with its single things, the largest first', () => {
    const reading = readContext(answer, '/work')!;
    expect(reading).toMatchObject({ used: 21_010, window: 400_000, compactAt: 367_000 });
    expect(reading.parts.map(({ id }) => id)).toEqual(['system_prompt', 'mcp_tools', 'mcp_tools_deferred', 'memory_files', 'messages', 'autocompact_buffer', 'free_space']);
    for (const part of reading.parts) expect(contextPartSchema.parse(part)).toEqual(part);
    expect(partOf(answer, 'mcp_tools')).toEqual({
      id: 'mcp_tools', kind: 'used', name: 'MCP tools', size: 382, itemCount: 2,
      items: [{ name: 'orc: create_task', size: 255 }, { name: 'orc: save_note', size: 127 }],
    });
    expect(partOf(answer, 'mcp_tools_deferred')).toMatchObject({ kind: 'deferred', items: [{ name: 'mail: send', size: 100 }] });
    expect(partOf(answer, 'memory_files')?.items?.map(({ name }) => name)).toEqual(['…/.claude/CLAUDE.md', 'docs/CLAUDE.md']);
  });

  it('limits names from outside in number and length', () => {
    const mcpTools = Array.from({ length: 200 }, (_, at) => ({ name: `mcp__x__${'long\n'.repeat(90)}${at}`, serverName: 'x', tokens: at }));
    const part = partOf({ ...answer, mcpTools }, 'mcp_tools')!;
    expect([part.items!.length, part.itemCount]).toEqual([50, 200]);
    expect(part.items![0]).toMatchObject({ size: 199, name: expect.stringMatching(/^x: long long .{60,}…$/) });
    expect(part.items!.every(({ name }) => name.length <= 80)).toBe(true);
  });

  it('keeps the name of a part without an id, and names no size for summing up when that is off', () => {
    const value = { ...answer, isAutoCompactEnabled: false, categories: [{ name: 'Something new', tokens: 5, kind: 'used' }] };
    expect(partOf(value, null)).toEqual({ id: null, kind: 'used', name: 'Something new', size: 5 });
    expect(readContext(value, '/work')).not.toHaveProperty('compactAt');
  });

  it.each([
    ['nothing', undefined],
    ['no categories', { ...answer, categories: [] }],
    ['a category without a kind, as from an older version', { ...answer, categories: [{ name: 'Messages', tokens: 5 }] }],
    ['no total', { ...answer, totalTokens: 0 }],
    ['no room', { ...answer, maxTokens: null }],
  ])('is not guessed from %s', (_name, value) => expect(readContext(value, '/work')).toBeNull());
});
