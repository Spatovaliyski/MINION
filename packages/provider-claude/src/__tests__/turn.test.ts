import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalRequest, CommandToCheck, Danger, Passed, PassOn } from '@orc/contracts';
import { tempDirOf } from '../env.ts';
import { isAlive } from './platform.ts';
import { createBench, doneOf, KEY, TOKEN, until, type Bench } from './setup.ts';

let bench: Bench;
const use = (...args: Parameters<typeof createBench>) => (bench = createBench(...args));
beforeEach(() => void use());
afterEach(async () => {
  await bench.cleanUp();
  expect(bench.left()).toEqual([]);
});

describe('a turn', () => {
  it('reports the session, the text and the answer with the cost of the session', async () => {
    const events = await bench.run();
    expect(events).toEqual([
      { type: 'session', ref: '11111111-1111-4111-8111-111111111111' },
      { type: 'text', block: expect.any(String), text: 'All done' },
      { type: 'done', outcome: 'ok', text: 'All done', sessionCostUsd: 0.5 },
    ]);
    expect(bench.started[0]?.owner).toEqual({ kind: 'claude', accountId: 'acc', turnId: 'turn' });
  });

  it('streams text and completes the same block', async () => {
    bench.fake('streaming');
    const events = await bench.run();
    const deltas = events.filter(event => event.type === 'text_delta');
    const full = events.filter(event => event.type === 'text');
    expect(deltas.map(event => event.text)).toEqual(['Hel', 'lo']);
    expect(full).toEqual([{ type: 'text', block: deltas[0]!.block, text: 'Hello' }]);
    expect(new Set(deltas.map(event => event.block)).size).toBe(1);
  });

  it('gives the pictures to the model beside the prompt', async () => {
    const data = Buffer.from('a picture').toString('base64');
    const events = await bench.run({ prompt: 'Look at picture 1', images: [{ type: 'image/png', data }] });
    expect(events.at(-1)).toMatchObject({ type: 'done', outcome: 'ok' });
    expect(bench.seen('prompt')).toHaveLength(1);
    expect(bench.seen('prompt')[0].message.content).toEqual([
      { type: 'text', text: 'Look at picture 1' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data } },
    ]);
  });

  it('has a temporary folder of its own when it works for another computer, because its commands may read all of it', async () => {
    const temps = async (extra: Parameters<Bench['run']>[0]) => {
      await bench.run(extra);
      return bench.seen('env').at(-1).CLAUDE_CODE_TMPDIR as string;
    };
    const own = await temps({});
    const lent = await temps({ isLent: true });
    const other = await temps({ isLent: true, cwd: bench.dir });
    expect(own).toBe(tempDirOf(join(bench.dir, 'scratch'), bench.account));
    for (const folder of [lent, other]) expect(dirname(folder)).toBe(own);
    expect(lent).not.toBe(other);
    expect(existsSync(lent)).toBe(true);
  });

  it('continues an earlier session', async () => {
    const ref = '22222222-2222-4222-8222-222222222222';
    const events = await bench.run({ resumeRef: ref });
    expect(events[0]).toEqual({ type: 'session', ref });
  });

  it('names the usual model when a session goes on without one, because Claude Code would keep the last', async () => {
    const resumeRef = '22222222-2222-4222-8222-222222222222';
    await bench.run();
    await bench.run({ resumeRef });
    await bench.run({ resumeRef, model: 'haiku' });
    const asked = bench.seen('args').filter(([first]: string[]) => first !== 'auth').map((args: string[]) => /--model[=,]([^,]+)/.exec(args.join())?.[1]);
    expect(asked).toEqual([undefined, 'default', 'haiku']);
  });

  it('passes the chosen effort on, also a level that is newer than this app', async () => {
    await bench.run({ effort: 'high' });
    await bench.run();
    await bench.run({ effort: 'ultra-deep' });
    const asked = bench.seen('args').filter(([first]: string[]) => first !== 'auth').map((args: string[]) => /--effort[=,]([^,]+)/.exec(args.join())?.[1]);
    expect(asked).toEqual(['high', undefined, 'ultra-deep']);
  });

  it('ends once when a signed-out CLI reports an error and then exits with code 1', async () => {
    bench.fake('signed-out', { FAKE_EXIT: '1' });
    const events = await bench.run();
    expect(events).toHaveLength(1);
    expect(doneOf(events)).toEqual({ type: 'done', outcome: 'error', kind: 'auth', text: expect.stringContaining('signed out') });
  });

  it('reports a limit with its reset time', async () => {
    bench.fake('limit', { FAKE_EXIT: '1' });
    const events = await bench.run();
    expect(events[0]).toEqual({ type: 'quota', windows: [{ label: '5h', minutes: 300, usedPct: 100, resetsAt: 1798600000000, model: null }] });
    expect(doneOf(events)).toMatchObject({ outcome: 'limit', resetsAt: 1798600000000, model: null });
  });

  it('reports the limit of a model that ends after the one of the account', async () => {
    bench.fake('limit+opus');
    expect(doneOf(await bench.run())).toMatchObject({ outcome: 'limit', resetsAt: 1798700000000, model: 'opus' });
  });

  it('reads the usage in the running session, because nothing else may ask during a turn', async () => {
    bench.fake('ok', { FAKE_USAGE: '{"rate_limits":{"five_hour":{"utilization":12,"resets_at":null}}}' });
    expect(await bench.run()).toContainEqual({ type: 'quota', windows: [{ label: '5h', minutes: 300, usedPct: 12, resetsAt: null, model: null }] });
    expect(bench.seen('pid')).toHaveLength(1);
  });

  describe('what fills the conversation', () => {
    const categories = [{ id: 'messages', name: 'Messages', tokens: 900, kind: 'used' }];
    const FAKE_CONTEXT = JSON.stringify({ categories, totalTokens: 900, maxTokens: 400_000 });

    it('is asked for after the result, without counting anything at Anthropic', async () => {
      bench.fake('ok', { FAKE_CONTEXT });
      expect(doneOf(await bench.run())).toEqual({ type: 'done', outcome: 'ok', text: 'All done', sessionCostUsd: 0.5, context: { used: 900, window: 400_000, parts: [{ id: 'messages', name: 'Messages', size: 900, kind: 'used' }] } });
      expect(bench.seen('get_context_usage')).toEqual([{ subtype: 'get_context_usage', detail: 'summary' }]);
    });

    it.each(['context-hang', 'context-unknown', 'ok'])('changes nothing about the turn without an answer: %s', async mode => {
      bench.fake(mode, { FAKE_EXIT: '0' });
      const events = await bench.run();
      expect(doneOf(events)).toEqual({ type: 'done', outcome: 'ok', text: 'All done', sessionCostUsd: 0.5 });
      expect(bench.seen('get_context_usage')).toHaveLength(1);
      expect(bench.logs).toEqual([]);
    });

    it('is not asked for when the model never answered', async () => {
      bench.fake('signed-out', { FAKE_CONTEXT });
      expect(doneOf(await bench.run())).not.toHaveProperty('context');
      expect(bench.seen('get_context_usage')).toEqual([]);
    });
  });

  it('shows that it is alive during long thinking, but not more than once per second', async () => {
    bench.fake('thinking');
    let alive = 0;
    await bench.run({}, undefined, event => void (alive += event.type === 'alive' ? 1 : 0));
    expect(alive).toBeGreaterThanOrEqual(2);
    expect(alive).toBeLessThanOrEqual(4);
  });

  describe('a message during the turn', () => {
    /** Passes one on as soon as that is possible. */
    const tell = async (mode: string, extra: Record<string, string> = {}) => {
      bench.fake(mode, extra);
      const became: Passed[] = [];
      let passOn: PassOn | undefined;
      const events = await bench.run({ onOpen: pass => void (passOn = pass, pass({ text: 'Use pnpm', images: [{ type: 'image/png', data: 'AA' }] }).then(how => became.push(how))) });
      return { events, became, passOn: passOn! };
    };

    it('reaches the agent after its current step, and is read once the program says so', async () => {
      const { events, became, passOn } = await tell('told');
      expect(became).toEqual(['read']);
      expect(events.filter(event => event.type === 'text')).toMatchObject([{ text: 'Read: Use pnpm' }]);
      expect(doneOf(events)).toMatchObject({ outcome: 'ok', text: 'The last answer' });
      expect(bench.seen('prompt')[1]).toMatchObject({ priority: 'next', message: { content: [{ type: 'text', text: 'Use pnpm' }, { type: 'image' }] } });
      // The turn is over, so it waits for the next one.
      expect(await passOn({ text: 'Too late' })).toBe('refused');
    });

    it('that came after the last step keeps the turn open until it is answered as well', async () => {
      const { events, became } = await tell('told+told-late');
      expect(became).toEqual(['read']);
      expect(doneOf(events)).toMatchObject({ outcome: 'ok', text: 'The last answer', sessionCostUsd: 0.7 });
    });

    it('that the program never confirms is not called read, and does not hold the turn', async () => {
      const { events, became } = await tell('told-silent');
      expect(became).toEqual(['unknown']);
      expect(doneOf(events)).toMatchObject({ outcome: 'ok' });
    });

    it('does not hide that the program crashed while it answered', async () => {
      expect(doneOf((await tell('told+told-late+told-crash')).events)).toMatchObject({ outcome: 'error' });
    });

    it('asks the program for confirmations only where somebody passes messages on', async () => {
      await bench.run();
      expect(bench.seen('args').at(-1).join(' ')).not.toContain('replay-user-messages');
      await bench.run({ onOpen: () => {} });
      expect(bench.seen('args').at(-1).join(' ')).toContain('replay-user-messages');
    });
  });

  it('does not wait for hours when Claude Code would', async () => {
    bench.fake('wait-for-limit');
    expect(doneOf(await bench.run())).toMatchObject({ outcome: 'limit', resetsAt: 1798600000000 });
  });

  it('explains a crash without giving the key away', async () => {
    bench.fake('crash');
    const account = { ...bench.account, auth: 'api_key' as const };
    await bench.provider.signInWithKey(account, KEY);
    const done = doneOf(await bench.run({ account }));
    expect(done).toMatchObject({ outcome: 'error', kind: 'process', text: expect.stringContaining('Out of memory') });
    expect(done.text).not.toContain(KEY);
  });

  it('keeps the key out of live text, also when it comes in pieces', async () => {
    bench.fake('spills-key');
    const account = { ...bench.account, auth: 'api_key' as const };
    await bench.provider.signInWithKey(account, KEY);
    const events = await bench.run({ account });
    const live = events.flatMap(event => (event.type === 'text_delta' ? [event.text] : [])).join('');
    expect(live).toMatch(/^The key is \[removed\] and the class ends in/);
    expect(JSON.stringify(events)).not.toContain(KEY.slice(9));
  });

  it('recognises a session that no longer exists', async () => {
    bench.fake('lost');
    expect(doneOf(await bench.run({ resumeRef: '22222222-2222-4222-8222-222222222222' }))).toMatchObject({ outcome: 'error', kind: 'session_lost' });
  });

  it('gives up on a CLI that never answers', async () => {
    await bench.cleanUp();
    use({ timing: { startMs: 600 } }).fake('never-start+ignore-eof');
    expect(doneOf(await bench.run())).toMatchObject({ outcome: 'error', kind: 'process', text: expect.stringContaining('did not start') });
  });

  it('ends a CLI that stays open after its result, with everything it left running', async () => {
    bench.fake('ok+ignore-eof+grandchild');
    expect(doneOf(await bench.run())).toMatchObject({ outcome: 'ok' });
    expect(isAlive(bench.seen('grandchild')[0])).toBe(false);
  });
});

describe('limits of our patience and memory', () => {
  it('ends a CLI that keeps talking after its result', async () => {
    bench.fake('ok+ignore-eof+chatty');
    expect(doneOf(await bench.run())).toMatchObject({ outcome: 'ok' });
  });

  it('ends a CLI that writes a line without end', async () => {
    bench.fake('endless-line');
    expect(doneOf(await bench.run())).toMatchObject({ outcome: 'error', kind: 'process', text: expect.stringContaining('too long') });
  });
});

describe('stopping', () => {
  it('does not start anything when the signal was aborted before', async () => {
    bench.stop.abort();
    expect(await bench.run()).toEqual([{ type: 'done', outcome: 'interrupted', text: expect.any(String) }]);
    expect(bench.started).toEqual([]);
  });

  it('ends as interrupted, with the whole tree gone', async () => {
    bench.fake('hang+ignore-eof+grandchild');
    const running = bench.run();
    await until(() => bench.seen('prompt').length > 0);
    bench.stop.abort();
    expect(doneOf(await running).outcome).toBe('interrupted');
    expect(isAlive(bench.seen('pid')[0])).toBe(false);
    expect(isAlive(bench.seen('grandchild')[0])).toBe(false);
  });

  it('does not take the result of the stop for the result of the work', async () => {
    bench.fake('hang+late-result');
    const running = bench.run();
    await until(() => bench.seen('prompt').length > 0);
    bench.stop.abort();
    expect(doneOf(await running).outcome).toBe('interrupted');
  });

  it('does not wait for a slow lookup of the program', async () => {
    const provider = (await import('../provider.ts')).createClaudeProvider({ commandSandbox: false })({
      platform: bench.platform,
      program: () => new Promise(() => {}),
      scratchDir: bench.dir,
      checkCommand: () => null, isHarmless: () => false,
      log: () => {},
    });
    const events = provider.run(bench.request(), async () => 'deny')[Symbol.asyncIterator]();
    const first = events.next();
    bench.stop.abort();
    expect((await first).value).toMatchObject({ outcome: 'interrupted' });
  });

  it('ends turns of one account through dispose', async () => {
    bench.fake('hang');
    const running = bench.run();
    await until(() => bench.seen('prompt').length > 0);
    await bench.provider.dispose('other');
    expect(isAlive(bench.seen('pid')[0])).toBe(true);
    await bench.provider.dispose('acc');
    expect(isAlive(bench.seen('pid')[0])).toBe(false);
    expect(doneOf(await running).outcome).toBe('interrupted');
  });

  it('still ends the turn when the tree cannot be killed', async () => {
    const { spawn } = bench.platform;
    bench.platform.spawn = (...args) => {
      const managed = spawn(...args);
      return { ...managed, kill: () => managed.kill().then(() => Promise.reject(new Error('refused'))) };
    };
    bench.fake('hang+ignore-eof');
    const running = bench.run();
    await until(() => bench.seen('prompt').length > 0);
    bench.stop.abort();
    expect(doneOf(await running).outcome).toBe('interrupted');
    expect(bench.logs.join()).toContain('Could not end Claude Code');
  });

  it('ends the program when nobody reads the events any more', async () => {
    bench.fake('streaming+ignore-eof');
    for await (const _event of bench.provider.run(bench.request(), async () => 'deny')) break;
    expect(isAlive(bench.seen('pid')[0])).toBe(false);
  });
});

describe('a program that must not be used', () => {
  it.each([
    ['too old', { version: '2.1.325' }, 'too old'],
    ['without a path, which would start the bundled copy', { path: '' }, 'not known'],
    ['with an unreadable version', { version: 'dev' }, 'version'],
  ])('refuses one %s', async (_name, change, reason) => {
    Object.assign(bench.program, change);
    expect(doneOf(await bench.run())).toMatchObject({ outcome: 'error', kind: 'process', text: expect.stringContaining(reason) });
    expect(bench.started).toEqual([]);
  });

  it('warns once about a version newer than the tested one', async () => {
    bench.program.version = '2.2.0';
    await bench.run();
    await bench.run();
    expect(bench.logs.filter(line => line.includes('newer'))).toHaveLength(1);
  });

  it('reports a missing file', async () => {
    bench.program.path = `${bench.dir}${process.platform === 'win32' ? '\\' : '/'}gone.exe`;
    expect(doneOf(await bench.run())).toMatchObject({ outcome: 'error', kind: 'process' });
  });
});

describe('what Claude Code is given', () => {
  const flag = (name: string) => bench.seen('args')[0].find((arg: string) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ??
    bench.seen('args')[0][bench.seen('args')[0].indexOf(`--${name}`) + 1];

  it('loads no settings and only the team server, and keeps the token off the command line', async () => {
    await bench.run();
    const args = bench.seen('args')[0] as string[];
    expect(args).toContain('--setting-sources=');
    expect(args).toContain('--strict-mcp-config');
    expect(JSON.stringify(args)).not.toContain(TOKEN);
    expect(JSON.stringify(bench.seen('env'))).not.toContain(TOKEN);
    expect(JSON.stringify(bench.seen('initialize'))).toContain(TOKEN);
    expect(JSON.stringify(bench.seen('initialize'))).toContain('"alwaysLoad":true');
    expect(bench.seen('initialize')[0].appendSystemPrompt).toBe('You are careful.');
    expect(bench.seen('prompt')[0].client_composed).toBe(true);
  });

  it.each([
    ['read', 'default', 'Read,Glob,Grep'],
    ['write', 'acceptEdits', 'Read,Glob,Grep,Edit,Write,NotebookEdit,Bash,PowerShell,TaskStop'],
    ['full', 'bypassPermissions', 'Read,Glob,Grep,Edit,Write,NotebookEdit,Bash,PowerShell,TaskStop'],
  ] as const)('%s access', async (access, permissionMode, tools) => {
    await bench.run({ access });
    expect(flag('permission-mode')).toBe(permissionMode);
    expect(flag('tools')).toBe(tools);
  });

  it.each([['read', 'default'], ['write', 'auto'], ['full', 'bypassPermissions']] as const)('leaves only what a %s turn would ask to the safety check', async (access, permissionMode) => {
    await bench.run({ access, isAutoReviewed: true });
    expect(flag('permission-mode')).toBe(permissionMode);
  });

  it('has no tools and no server for a turn that only answers', async () => {
    await bench.run({ access: 'read', mcp: null });
    expect(flag('tools')).toBe('');
    expect(JSON.stringify(bench.seen('args'))).not.toContain('mcp__orc');
    expect(JSON.stringify(bench.seen('initialize'))).not.toContain('127.0.0.1:1/mcp');
  });

  it('turns the sandbox on for write access only, and only where there is one', async () => {
    await bench.run();
    expect(JSON.stringify(bench.seen('args'))).not.toContain('sandbox');
    expect(await bench.provider.sandbox(bench.account)).toEqual({ state: 'not_applicable', note: expect.any(String) });

    await bench.cleanUp();
    use({ commandSandbox: true });
    await bench.run({ access: 'full' });
    await bench.run({ access: 'read' });
    expect(JSON.stringify(bench.seen('args'))).not.toContain('sandbox');
    await bench.run({ access: 'write' });
    expect(JSON.stringify(bench.seen('args')[2])).toContain('sandbox');
    expect(await bench.provider.sandbox(bench.account)).toEqual({ state: 'ready', note: null });
  });

  it('offers the tool for a to-do list only to a turn that has one, and none at all without tools', async () => {
    await bench.run({ access: 'read', hasTodo: true });
    await bench.run({ access: 'read' });
    await bench.run({ hasTodo: true, mcp: null });
    expect(bench.seen('args').map(args => JSON.stringify(args).includes('TodoWrite'))).toEqual([true, false, false]);
  });

  it('never passes on variables that would select another account', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'from-the-daemon');
    const env = { ...bench.request().env, ANTHROPIC_AUTH_TOKEN: 'x', CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_PROFILE: 'work', ENABLE_CLAUDEAI_MCP_SERVERS: 'true', MY_VAR: 'kept' };
    await bench.run({ env });
    vi.unstubAllEnvs();
    const seen = bench.seen('env')[0];
    expect(seen).toMatchObject({ CLAUDE_CONFIG_DIR: bench.home, MY_VAR: 'kept', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS: '1', CLAUDE_CODE_ENABLE_TASKS: '0', ENABLE_CLAUDEAI_MCP_SERVERS: 'false' });
    for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'ANTHROPIC_PROFILE']) expect(seen).not.toHaveProperty(name);
  });

  it('gives each account a temporary folder of its own, which its turns share', async () => {
    const temps = join(bench.dir, 'scratch');
    const mine = join(temps, 't-acc');
    const env = { ...bench.request().env, TEMP: 'C:/shared', Tmp: 'C:/shared', TMPDIR: '/shared', CLAUDE_CODE_TMPDIR: 'C:/shared' };
    bench.fake('hang');
    const first = bench.run({ env });
    await until(() => bench.seen('prompt').length === 1);
    // What the first turn is still using has to survive the start of the second.
    writeFileSync(join(mine, 'in-use.txt'), 'x');
    const second = bench.run({ env });
    await until(() => bench.seen('prompt').length === 2);
    expect(existsSync(join(mine, 'in-use.txt'))).toBe(true);
    bench.stop.abort();
    await Promise.all([first, second]);
    for (const seen of bench.seen('env')) expect(seen).toMatchObject({ CLAUDE_CODE_TMPDIR: mine, TEMP: mine, TMP: mine, TMPDIR: mine });

    await bench.provider.whoAmI({ ...bench.account, id: 'other' });
    expect(bench.seen('env').at(-1)).toMatchObject({ CLAUDE_CODE_TMPDIR: join(temps, 't-other'), TEMP: join(temps, 't-other') });
    expect(readdirSync(temps).sort()).toEqual(['t-acc', 't-other']);
  });

  it('gives an API-key account its key, and refuses to run without one', async () => {
    const account = { ...bench.account, auth: 'api_key' as const };
    expect(doneOf(await bench.run({ account }))).toMatchObject({ outcome: 'error', kind: 'auth' });
    await bench.provider.signInWithKey(account, KEY);
    await bench.run({ account });
    expect(bench.seen('env')[0]).toMatchObject({ ANTHROPIC_API_KEY: KEY, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' });
  });
});

describe('approvals', () => {
  const tool = (name: string, input: object, more: object = {}) => bench.fake('tool', { FAKE_TOOL: JSON.stringify({ name, input, ...more }) });

  it('asks the owner and passes the answer on', async () => {
    tool('Bash', { command: 'pnpm test\nsecond line' });
    const asked: ApprovalRequest[] = [];
    const events = await bench.run({}, async request => (asked.push(request), 'allow'));
    expect(asked).toEqual([
      expect.objectContaining({ turnId: 'turn', detail: { kind: 'command', command: 'pnpm test\nsecond line', cwd: bench.worktree, shell: 'bash' } }),
    ]);
    expect(bench.seen('answer')[0].behavior).toBe('allow');
    expect(events.filter(event => event.type === 'tool')).toEqual([
      { type: 'tool', callId: 'tool-1', name: 'Bash', summary: 'pnpm test', phase: 'start' },
      { type: 'tool', callId: 'tool-1', name: 'Bash', summary: '', phase: 'end', ok: true },
    ]);
  });

  it('says where the shell is now, which can be another folder than the one the turn started in', async () => {
    const cwd = join(bench.worktree, 'packages', 'web');
    tool('PowerShell', { command: 'pnpm test' }, { cwd });
    const asked: ApprovalRequest[] = [];
    await bench.run({}, async request => (asked.push(request), 'allow'));
    expect(asked[0]?.detail).toEqual({ kind: 'command', command: 'pnpm test', cwd, shell: 'powershell' });
  });

  it.each([
    ['nothing said where the shell is', { skipHook: true }],
    ['the folder is empty', { cwd: '' }],
    ['the folder belongs to another call', { hookId: 'tool-0' }],
  ])('claims no folder and no shell when %s', async (_, more) => {
    tool('Bash', { command: 'pnpm test' }, more);
    const asked: ApprovalRequest[] = [];
    await bench.run({}, async request => (asked.push(request), 'allow'));
    expect(asked[0]?.detail).toStrictEqual({ kind: 'command', command: 'pnpm test', cwd: null });
  });

  it('names no shell when Claude Code says that the answer must not be kept', async () => {
    tool('Bash', { command: 'pnpm test' }, { asking: { suppress_always_allow_rule: true } });
    const asked: ApprovalRequest[] = [];
    await bench.run({}, async request => (asked.push(request), 'allow'));
    expect(asked[0]?.detail).toStrictEqual({ kind: 'command', command: 'pnpm test', cwd: bench.worktree });
  });

  it('does not show the key in a question, which is stored', async () => {
    tool('Bash', { command: `curl -H "x-api-key: ${KEY}" \\\n  "a\\b"` });
    const account = { ...bench.account, auth: 'api_key' as const };
    await bench.provider.signInWithKey(account, KEY);
    const asked: ApprovalRequest[] = [];
    await bench.run({ account }, async request => (asked.push(request), 'deny'));
    // Without a shell, because the text shown is no longer the one that runs.
    expect(asked[0]?.detail).toStrictEqual({ kind: 'command', command: 'curl -H "x-api-key: [removed]" \\\n  "a\\b"', cwd: bench.worktree });
  });

  it('treats a denial and a broken answer as no', async () => {
    tool('Bash', { command: 'ls' });
    await bench.run({}, async () => 'deny');
    await bench.run({}, async () => Promise.reject(new Error('broken')));
    expect(bench.seen('answer').map(answer => answer.behavior)).toEqual(['deny', 'deny']);
  });

  it('withdraws the question when the turn is stopped', async () => {
    tool('Bash', { command: 'ls' });
    let question: ApprovalRequest | undefined;
    const running = bench.run({}, request => {
      question = request;
      return new Promise(resolve => request.signal.addEventListener('abort', () => resolve('deny')));
    });
    await until(() => question !== undefined);
    bench.stop.abort();
    expect(doneOf(await running).outcome).toBe('interrupted');
    expect(question!.signal.aborted).toBe(true);
  });

  it('still asks what the safety check leaves open', async () => {
    tool('Bash', { command: 'ls' });
    const approve = vi.fn(async () => 'deny' as const);
    await bench.run({ isAutoReviewed: true }, approve);
    expect(approve).toHaveBeenCalledOnce();
    expect(bench.seen('answer')[0].behavior).toBe('deny');
  });

  it('asks nothing with full access', async () => {
    tool('Bash', { command: 'ls' });
    const approve = vi.fn(async () => 'deny' as const);
    await bench.run({ access: 'full' }, approve);
    expect(approve).not.toHaveBeenCalled();
    expect(bench.seen('answer')[0].behavior).toBe('allow');
  });

  describe('of a command in which the check finds something', () => {
    let found: Danger;
    const command = 'git branch -D main';
    let checked: CommandToCheck[];
    let watched: Bench;
    beforeEach(() => {
      checked = [];
      found = { isCertain: true, why: 'branch', target: 'main' };
      watched = createBench({}, asked => (checked.push(asked), asked.command === command ? found : null));
    });
    afterEach(() => watched.cleanUp());
    const runs = (name: string, input: object, more: object = {}) => watched.fake('tool', { FAKE_TOOL: JSON.stringify({ name, input, ...more }) });

    it.each([
      ['full access', { access: 'full' as const }],
      ['a normal turn', {}],
      ["Claude's own safety check", { isAutoReviewed: true }],
      ['the agent without a team', { access: 'full' as const, isDirect: true }],
    ])('waits for the owner, with %s', async (_, more) => {
      runs('Bash', { command });
      const asked: ApprovalRequest[] = [];
      await watched.run(more, async request => (asked.push(request), 'deny'));
      expect(asked.map(({ detail }) => detail)).toEqual([{ kind: 'command', command, cwd: watched.worktree, shell: 'bash', danger: found }]);
      expect(watched.seen('hook')).toEqual(['ask']);
      expect(watched.seen('answer')[0]).toMatchObject({ behavior: 'deny', message: expect.stringContaining("branches, tags or worktrees of the project's repository, and the owner did not allow it") });
      expect(checked).toEqual([
        { shell: 'bash', command, cwd: watched.worktree, root: watched.worktree, tempDir: join(watched.dir, 'scratch', 't-acc'), accountDir: watched.home, isDirect: 'isDirect' in more },
      ]);
      await watched.run(more, async () => 'allow');
      expect(watched.seen('answer')[1].behavior).toBe('allow');
      await watched.run(more, async () => ({ refused: 'The Manager declined it and wrote:\n> Name the folder' }));
      expect(watched.seen('answer')[2]).toMatchObject({ behavior: 'deny', message: 'This command did not run. The Manager declined it and wrote:\n> Name the folder' });
    });

    it('is found again when the hook was left out', async () => {
      runs('Bash', { command }, { skipHook: true });
      const asked: ApprovalRequest[] = [];
      await watched.run({ access: 'full' }, async request => (asked.push(request), 'deny'));
      expect(asked[0]?.detail).toEqual({ kind: 'command', command, cwd: null, danger: found });
      expect(checked[0]?.cwd).toBeNull();
    });

    it('hides a key in what it would have hit', async () => {
      found.target = KEY;
      const account = { ...watched.account, auth: 'api_key' as const };
      await watched.provider.signInWithKey(account, KEY);
      runs('Bash', { command });
      const asked: ApprovalRequest[] = [];
      await watched.run({ account, access: 'full' }, async request => (asked.push(request), 'deny'));
      expect(JSON.stringify(asked)).not.toContain(KEY);
      expect(asked[0]?.detail).toMatchObject({ danger: { why: 'branch' } });
    });
  });

  it.each([{}, { skipHook: true }])('runs no command that could not be checked, not even with full access: %j', async more => {
    const broken = createBench({}, () => {
      throw new Error('broken');
    });
    try {
      const approve = vi.fn(async () => 'allow' as const);
      for (const input of [{ command: 'ls' }, { command: 7 }]) {
        broken.fake('tool', { FAKE_TOOL: JSON.stringify({ name: 'Bash', input, ...more }) });
        const events = await broken.run({ access: 'full' }, approve);
        expect(events).toContainEqual(expect.objectContaining({ type: 'tool', phase: 'end', ok: false }));
      }
      expect(approve).not.toHaveBeenCalled();
    } finally {
      await broken.cleanUp();
    }
  });

  it.each(['read', 'write', 'full'] as const)('refuses tools of other servers with %s access, in the hook and without it', async access => {
    const approve = vi.fn(async () => 'allow' as const);
    tool('mcp__claude_ai_Gmail__send', {});
    await bench.run({ access }, approve);
    expect(bench.seen('hook')).toEqual(['deny']);
    tool('mcp__claude_ai_Gmail__send', {}, { skipHook: true });
    await bench.run({ access }, approve);
    expect(bench.seen('answer')[0].behavior).toBe('deny');
    expect(approve).not.toHaveBeenCalled();
  });

  it('blocks a write outside the worktree in the hook, even if nobody would be asked', async () => {
    tool('Write', { file_path: `${bench.dir}/outside.txt`, content: 'x' }, { skipAsking: true });
    const events = await bench.run();
    expect(bench.seen('hook')).toEqual(['deny']);
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool', phase: 'end', ok: false }));
  });
});
