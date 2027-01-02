import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { requireVersion } from '../config.ts';
import { callFailure, turnFailure } from '../failure.ts';
import { commandApproval, fileApproval, toolEvent } from '../items.ts';
import { readAccount, readItem, readTurnError } from '../protocol.ts';
import { RpcError } from '../rpc.ts';
import { TurnTokens } from '../tokens.ts';

const failed = (codexErrorInfo: unknown, message = 'why') => turnFailure(readTurnError({ message, codexErrorInfo }));

describe('the tokens of a turn', () => {
  const total = (input: number, cached = 0, written?: number, output = 0) => ({
    total: { inputTokens: input, cachedInputTokens: cached, ...(written !== undefined && { cacheWriteInputTokens: written }), outputTokens: output },
    last: { inputTokens: 1, cachedInputTokens: 1, outputTokens: 1 },
  });
  const count = (isNewThread: boolean, ...updates: [string, unknown][]) => {
    const tokens = new TurnTokens(isNewThread);
    for (const [turnId, tokenUsage] of updates) tokens.read({ threadId: 't', turnId, tokenUsage });
    return tokens.of('now');
  };

  it('count from zero when the turns before were refused before they used any', () => {
    const first = { total: total(100, 60).total, last: total(100, 60).total };
    expect(count(false, ['now', first], ['now', total(250, 150, undefined, 9)])).toMatchObject({ inputTokens: 100, cachedTokens: 150, outputTokens: 9 });
    expect(count(false, ['now', total(250)], ['now', first])).toBeUndefined();
  });

  it('are the total without that of the turns before, and no token counts twice', () => {
    expect(count(true, ['now', total(100, 60, 30, 7)], ['now', total(300, 200, 40, 20)])).toEqual({ inputTokens: 60, cachedTokens: 200, cacheWriteTokens: 40, outputTokens: 20 });
    expect(count(false, ['before', total(300, 200, 40, 20)], ['now', total(400, 280, 50, 25)])).toEqual({ inputTokens: 10, cachedTokens: 80, cacheWriteTokens: 10, outputTokens: 5 });
    // Without a number for the cache writes, those tokens are in the input.
    expect(count(true, ['now', total(100, 60)])).toEqual({ inputTokens: 40, cachedTokens: 60, cacheWriteTokens: 0, outputTokens: 0 });
  });

  it('are none for a request that was refused', () => {
    expect(count(false, ['before', total(300)], ['now', total(300)])).toMatchObject({ inputTokens: 0, outputTokens: 0 });
  });

  it('are left out when they are not known', () => {
    expect(count(true)).toBeUndefined();
    expect(count(false, ['now', total(400)])).toBeUndefined();
    expect(count(false, ['before', total(300)])).toBeUndefined();
    expect(count(false, ['before', total(300)], ['now', total(20)])).toBeUndefined();
    for (const odd of [null, 7, {}, { total: { inputTokens: 'many', outputTokens: 1 } }]) expect(count(true, ['now', odd])).toBeUndefined();
  });

  it('keep the last real count when the context is full', () => {
    expect(count(true, ['now', total(500, 100)], ['now', total(0)])).toMatchObject({ inputTokens: 400, cachedTokens: 100 });
  });
});

describe('how full a thread is', () => {
  const read = (...updates: unknown[]) => {
    const tokens = new TurnTokens(true);
    for (const tokenUsage of updates) tokens.read({ threadId: 't', turnId: 'now', tokenUsage });
    return tokens.context;
  };
  const total = { inputTokens: 90_000, outputTokens: 900 };

  it('is the last request alone, in the room Codex names', () => {
    expect(read({ total, last: { totalTokens: 1020, inputTokens: 1000, outputTokens: 20 }, modelContextWindow: 258_400 })).toEqual({ used: 1020, window: 258_400 });
    // When only the whole is filled in.
    expect(read({ total, last: { totalTokens: 500, inputTokens: 0, outputTokens: 0 }, modelContextWindow: null })).toEqual({ used: 500, window: null });
    expect(read({ total, last: { inputTokens: 1000, outputTokens: 20 } })).toEqual({ used: 1020, window: null });
  });

  it('keeps what it knew when a later report names nothing, and never takes the total', () => {
    expect(read({ total, last: { totalTokens: 1020 }, modelContextWindow: 258_400 }, { total })).toEqual({ used: 1020, window: 258_400 });
    for (const odd of [null, {}, { total }, { total, last: { totalTokens: 0 } }]) expect(read(odd)).toBeUndefined();
  });
});

describe('failed turns', () => {
  it.each(['usageLimitExceeded', 'sessionBudgetExceeded', 'organizationSpendLimitExceeded'])('%s is a limit', info => {
    expect(failed(info)).toEqual({ outcome: 'limit', text: 'why' });
  });

  it.each([
    ['unauthorized', 'auth'],
    [{ httpConnectionFailed: { httpStatusCode: 401 } }, 'auth'],
    ['serverOverloaded', 'overloaded'],
    ['rateLimitExceeded', 'overloaded'],
    [{ responseTooManyFailedAttempts: { httpStatusCode: 429 } }, 'overloaded'],
    [{ responseStreamDisconnected: { httpStatusCode: null } }, 'overloaded'],
    [{ httpConnectionFailed: { httpStatusCode: 503 } }, 'overloaded'],
    [{ httpConnectionFailed: { httpStatusCode: 400 } }, 'other'],
    ['contextWindowExceeded', 'context_full'],
    ['sandboxError', 'sandbox'],
    ['badRequest', 'other'],
    ['somethingFromTheFuture', 'other'],
    [null, 'other'],
  ])('%j is %s', (info, kind) => expect(failed(info)).toEqual({ outcome: 'error', kind, text: 'why' }));

  it('always has a readable reason', () => {
    expect(failed('badRequest', '').text).toContain('badRequest');
    expect(turnFailure(null).text).not.toBe('');
  });

  it.each([
    [new RpcError(-32600, 'no rollout found for thread id x'), 'session_lost'],
    [new RpcError(-32600, 'invalid session id: found z'), 'session_lost'],
    [new RpcError(-32001, 'Server overloaded; retry later.'), 'overloaded'],
    [new RpcError('timeout', 'no answer'), 'process'],
    [new RpcError('closed', 'gone'), 'process'],
    [new RpcError(-32600, 'model is not known'), 'other'],
  ])('a refused call: %s', (error, kind) => expect(callFailure(error)).toMatchObject({ outcome: 'error', kind }));
});

describe('items', () => {
  const cwd = resolve('/work');
  const item = (fields: object) => readItem({ id: 'i1', ...fields })!;

  it('shows the bare command, and whether it worked', () => {
    const run = item({ type: 'commandExecution', command: 'pwsh -Command "pnpm test"', commandActions: [{ command: 'pnpm test\nmore' }], status: 'failed', exitCode: 1 });
    expect(toolEvent(run, cwd, 'end')).toEqual({ type: 'tool', callId: 'i1', name: 'shell', summary: 'pnpm test', phase: 'end', ok: false });
  });

  it('names changed files relative to the worktree', () => {
    const patch = item({ type: 'fileChange', status: 'completed', changes: [{ path: resolve(cwd, 'src/a.ts') }, { path: resolve('/other/b.ts') }] });
    expect(toolEvent(patch, cwd, 'end')).toMatchObject({ summary: `src/a.ts, ${resolve('/other/b.ts')}`, ok: true });
  });

  it('names our own tools the way agents see them', () => {
    expect(toolEvent(item({ type: 'mcpToolCall', server: 'orc', tool: 'get_task', status: 'inProgress' }), cwd, 'start')).toMatchObject({ name: 'mcp__orc__get_task' });
  });

  it('says where a picture lies that Codex looked at, once it has', () => {
    const view = item({ type: 'imageView', path: '/tmp/a.png' });
    expect(toolEvent(view, cwd, 'start')).not.toHaveProperty('picture');
    expect(toolEvent(view, cwd, 'end')).toMatchObject({ name: 'view_image', ok: true, picture: { path: '/tmp/a.png' } });
  });

  it('names the picture of a page that Codex looked at, and of no other tool', () => {
    const call = (tool: string) => item({ type: 'mcpToolCall', server: 'orc', tool, status: 'completed', arguments: { address: 'localhost:5173' }, result: { content: [{ type: 'text', text: '{}' }, { type: 'image', data: 'BBBB', mimeType: 'image/jpeg' }] } });
    expect(toolEvent(call('look_at_page'), cwd, 'end')).toMatchObject({ summary: 'localhost:5173', picture: { data: 'BBBB' } });
    expect(toolEvent(call('get_task'), cwd, 'end')).not.toHaveProperty('picture');
  });

  it('names the skills whose instructions a command read, as Codex reports it', () => {
    const run = (status: string, ...commandActions: object[]) => item({ type: 'commandExecution', command: 'x', commandActions, status });
    const skill = (name: string) => ({ type: 'read', command: 'cat', name: 'SKILL.md', path: `/work/.agents/skills/${name}/SKILL.md` });
    expect(toolEvent(run('completed', skill('one'), skill('two'), { type: 'read', path: '/work/a.md' }), cwd, 'end')).toMatchObject({ skills: ['one', 'two'] });
    expect(toolEvent(run('failed', skill('one')), cwd, 'end')).not.toHaveProperty('skills');
    // Only named in a search, so not used.
    expect(toolEvent(run('completed', { ...skill('one'), type: 'search' }), cwd, 'end')).not.toHaveProperty('skills');
  });

  it('ignores items that are not tools or are unknown', () => {
    expect(toolEvent(item({ type: 'reasoning' }), cwd, 'start')).toBeNull();
    expect(toolEvent(item({ type: 'hologram' }), cwd, 'start')).toBeNull();
  });
});

describe('approvals', () => {
  it('shows the full command', () => {
    const command = `pwsh -Command '${'x'.repeat(500)}'`;
    expect(commandApproval({ kind: 'command', command, cwd: '/w', reason: 'network' })).toEqual({
      title: 'Codex asks to run a command: network',
      detail: { kind: 'command', command, cwd: '/w', shell: 'codex', says: 'network' },
    });
  });

  it('names the shell only when Codex asks for nothing but the command', () => {
    const plain = {
      kind: 'command', threadId: 't', turnId: 'u', itemId: 'i', startedAtMs: 1, environmentId: 'local', approvalId: null, reason: 'why', command: 'pnpm test', cwd: '/w',
      networkApprovalContext: null, additionalPermissions: null, commandActions: [{ type: 'unknown', command: 'pnpm test' }],
      // Only offers: they count when the answer picks them, and ours never does.
      proposedExecpolicyAmendment: ['pnpm', 'test'], availableDecisions: ['accept', 'cancel'],
    };
    const shellOf = (more: object) => {
      const { detail } = commandApproval({ ...plain, ...more });
      return 'shell' in detail ? detail.shell : 'none';
    };
    expect(shellOf({})).toBe('codex');
    for (const more of [
      { kind: 'writeStdin' },
      { kind: 'humanCommand' },
      { kind: undefined },
      { cwd: null },
      { cwd: '' },
      { cwd: 'src' },
      { command: null },
      { environmentId: 'another-computer' },
      { approvalId: 'part-of-a-command' },
      { networkApprovalContext: { host: 'npmjs.org', protocol: 'https' } },
      { networkApprovalContext: {} },
      { additionalPermissions: { network: { enabled: true }, fileSystem: null } },
      { proposedNetworkPolicyAmendments: [{ host: 'npmjs.org', action: 'allow' }] },
      { somethingNew: true },
    ]) {
      expect([more, shellOf(more)]).toEqual([more, 'none']);
    }
  });

  it('shows everything it knows when there is no command', () => {
    expect(commandApproval({ kind: 'writeStdin', itemId: 'i1' }).detail).toEqual({ kind: 'tool', name: 'shell', input: { kind: 'writeStdin', itemId: 'i1' } });
    expect(commandApproval({ networkApprovalContext: { host: 'npmjs.org', protocol: 'https' } }).detail).toMatchObject({ name: 'network', input: { host: 'npmjs.org' } });
  });

  it('has nothing to show for a file change without files', () => {
    expect(fileApproval({ itemId: 'i1' }, undefined)).toBeNull();
    expect(fileApproval({ grantRoot: '/x' }, undefined)?.title).toContain('/x');
  });
});

describe('guards', () => {
  it('never mistakes a strange answer for signed out', () => {
    expect(readAccount({ account: null })).toBeNull();
    expect(() => readAccount({})).toThrow();
    expect(() => readAccount(undefined)).toThrow();
  });

  it.each(['0.162.1', '0.180.0', 'codex-cli 1.0.0', '0.180.0-alpha.2'])('accepts Codex %s', version => {
    expect(() => requireVersion({ path: '', version, source: 'system' })).not.toThrow();
  });
  it.each(['0.162.0', '0.99.9', 'unknown'])('refuses Codex %s', version => {
    expect(() => requireVersion({ path: '', version, source: 'system' })).toThrow(expect.objectContaining({ code: 'unavailable' }));
  });
});
