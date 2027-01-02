import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AgentEvent, ApprovalRequest, CheckCommand, TurnRequest } from '@orc/contracts';
import { CodexAccount } from '../account.ts';
import { requireFileStore } from '../sign-in.ts';
import { createBench, isAlive, type Bench } from '../testing/bench.ts';
import { installedCodex } from '../testing/installed-codex.ts';
import { startMockModel, type MockModel } from '../testing/mock-model.ts';

/**
 * The installed Codex, always with an empty temporary CODEX_HOME. Nothing here signs in, and
 * turns talk to a pretend model on this computer.
 */
const exe = installedCodex();
const windows = process.platform === 'win32';
const benches: Bench[] = [];
const bench = (config?: string, check?: CheckCommand): Bench => {
  const made = createBench({ exe: exe!, ...(check && { check }) });
  benches.push(made);
  if (config) writeFileSync(join(made.account.homeDir, 'config.toml'), config);
  return made;
};
afterEach(async () => {
  await Promise.all(benches.splice(0).map(made => made.close()));
});

/** A PNG of a single white dot. Codex reads the pictures it is given, so it has to be a whole one. */
const dot = (): string => {
  const chunk = (type: string, data: Buffer) => {
    const named = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const [length, check] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    check.writeUInt32BE(crc32(named));
    return Buffer.concat([length, named, check]);
  };
  // 1 by 1, 8 bits of grey.
  const header = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from([0, 255]))), chunk('IEND', Buffer.alloc(0))]).toString('base64');
};

/** What Codex always offers. The plan is only talk, questions are declined, and patches fail in the read-only sandbox. */
const HARMLESS = new Set(['update_plan', 'request_user_input', 'apply_patch']);

const texts = (events: AgentEvent[]) => events.flatMap(event => (event.type === 'text' ? [event.text] : []));
const refOf = (events: AgentEvent[]) => events.find(event => event.type === 'session')!.ref;

describe.skipIf(!exe)(`installed Codex ${exe?.version ?? '(not found)'}`, { timeout: 60_000 }, () => {
  it('answers signed out, and keeps logins in the account folder', async () => {
    const b = bench();
    expect(await b.codex.whoAmI(b.account)).toBeNull();
    await expect(b.codex.readQuota(b.account)).rejects.toMatchObject({ code: 'unauthorized' });
    expect(readFileSync(join(b.account.homeDir, 'config.toml'), 'utf8')).toContain('cli_auth_credentials_store = "file"');
    expect(existsSync(join(b.account.homeDir, 'auth.json'))).toBe(false);
    const account = new CodexAccount({ platform: b.platform, program: async () => exe!, scratchDir: b.cwd, checkCommand: () => null, isHarmless: () => false, log: () => {} }, b.account);
    await expect(account.use(requireFileStore)).resolves.toBeUndefined();
    await account.dispose();
  });

  it('lists its models, also signed out', async () => {
    const b = bench();
    const models = await b.codex.listModels(b.account);
    expect(models.length).toBeGreaterThan(1);
    expect(models.filter(({ isDefault }) => isDefault)).toHaveLength(1);
    expect(models.map(({ id }) => id).join()).toContain('gpt-');
    // Hidden, because it is not for people.
    expect(models.map(({ id }) => id)).not.toContain('codex-auto-review');
  });

  it.runIf(windows)('is made ready for write turns without administrator approval', async () => {
    const b = bench();
    expect((await b.codex.sandbox(b.account)).state).toBe('needs_setup');
    // Includes a real command that could not write outside its folder.
    expect(await b.codex.setUpSandbox(b.account, 'unelevated')).toEqual({ state: 'ready', note: null });
  });

  describe('with a pretend model', () => {
    let model: MockModel;
    beforeAll(async () => void (model = await startMockModel()));
    afterAll(() => model.close());
    const mcp = (token: string): Pick<TurnRequest, 'mcp'> => ({ mcp: { url: `${model.url}/mcp`, token } });
    const long = 'setTimeout(() => {}, 60000)';
    const leaveRunning = (b: Bench) => {
      const pidFile = join(b.cwd, 'pid.txt');
      writeFileSync(join(b.cwd, 'long.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); ${long};`);
      return { pid: () => Number(readFileSync(pidFile, 'utf8')), started: () => existsSync(pidFile) };
    };

    it('offers no way to run or read anything to a turn that only answers', async () => {
      const b = bench(model.config);
      const before = model.tools.length;
      const calls = model.mcp.length;
      model.script({ tool: 'exec_command', args: { cmd: 'echo hello' } }, 'Only words');
      const { events, done } = await b.run('hello', { mcp: null });
      expect(done).toMatchObject({ type: 'done', outcome: 'ok', text: 'Only words' });
      expect(events.filter(({ type }) => type === 'tool')).toEqual([]);
      const offered = new Set(model.tools.slice(before).flat());
      expect([...offered].filter(name => !HARMLESS.has(name))).toEqual([]);
      expect(model.mcp).toHaveLength(calls);
    });

    it('streams, calls our tools with the token of each turn, and ignores the settings of the repository', async () => {
      const b = bench(model.config);
      mkdirSync(join(b.cwd, '.codex'));
      writeFileSync(join(b.cwd, '.codex', 'config.toml'), `[mcp_servers.repo]\nurl = "${model.url}/mcp-of-the-repository"\n`);
      const tool = { tool: 'get_task', namespace: 'mcp__orc', args: {} };

      Object.assign(model.tokens, { input: 100, cached: 60, written: 30, output: 7 });
      // Two requests each, one of them for the call.
      const usage = { inputTokens: 20, cachedTokens: 120, cacheWriteTokens: 60, outputTokens: 14 };
      model.script(tool, 'First answer');
      const first = await b.run('hello', { ...mcp('one'), access: 'full' });
      // The last request alone, with its answer, in the room Codex has for the model.
      const context = { used: 107, window: expect.any(Number) };
      expect(first.done).toEqual({ type: 'done', outcome: 'ok', text: 'First answer', usage, context });
      expect(first.events.map(({ type }) => type)).toEqual(expect.arrayContaining(['session', 'tool', 'text_delta', 'text', 'done']));
      expect(first.events).toContainEqual(expect.objectContaining({ type: 'tool', name: 'mcp__orc__get_task', phase: 'end', ok: true }));

      model.script(tool, 'Second answer');
      const second = await b.run('again', { ...mcp('two'), access: 'read', resumeRef: refOf(first.events) });
      expect(texts(second.events)).toEqual(['Second answer']);
      expect(second.done.usage).toEqual(usage);
      // Four requests into the thread and still the same: no running total.
      expect(second.done.context).toEqual(first.done.context);
      expect(refOf(second.events)).toBe(refOf(first.events));
      expect(model.mcp.filter(({ method }) => method === 'tools/call').map(({ authorization }) => authorization)).toEqual(['Bearer one', 'Bearer two']);
      expect(model.mcp.filter(({ path }) => path !== '/mcp')).toEqual([]);

      // Ends Codex first, because it keeps some of these files locked.
      await b.codex.dispose();
      const onDisk = readdirSync(b.account.homeDir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
      for (const { parentPath, name } of onDisk) expect(readFileSync(join(parentPath, name), 'latin1')).not.toMatch(/Bearer (one|two)/);
    });

    it('reports its plan, also in a turn that may only read', async () => {
      const b = bench(model.config);
      Object.assign(model.tokens, { input: 100, cached: 60, written: 30, output: 7 });
      const plan = (...statuses: string[]) => ({ tool: 'update_plan', args: { plan: statuses.map((status, i) => ({ step: `Step ${i + 1}`, status })) } });
      model.script(plan('in_progress', 'pending'), plan('completed', 'completed'), 'Done');
      const { events } = await b.run('hello', { ...mcp('plan'), access: 'read', hasTodo: true });
      const lists = events.filter(event => event.type === 'todo');
      expect(lists.map(({ steps }) => steps.map(({ state }) => state).join())).toEqual(expect.arrayContaining(['doing,open', 'done,done']));
      expect(lists[0]!.steps[0]!.text).toBe('Step 1');
      expect(lists.at(-1)!.usage).toEqual({ inputTokens: 30, cachedTokens: 180, cacheWriteTokens: 90, outputTokens: 21 });
      const withList = model.tools.at(-1)!;
      await b.run('hello', { ...mcp('plan'), access: 'read' });
      expect(withList.filter(name => !model.tools.at(-1)!.includes(name))).toEqual(['update_plan']);
    });

    it('sends a picture to the model once, as part of the conversation', async () => {
      const b = bench(model.config);
      const data = dot();
      /** How often the last request held a picture. */
      const pictures = () => model.bodies.at(-1)!.split('"input_image"').length - 1;
      model.script('A dot');
      const first = await b.run('what is this', { ...mcp('picture'), images: [{ type: 'image/png', data }] });
      expect(first.done).toMatchObject({ outcome: 'ok', text: 'A dot' });
      expect(model.bodies.at(-1)).toContain(`data:image/png;base64,${data}`);
      expect(pictures()).toBe(1);
      // The next turn sends none, and the conversation still has the one.
      model.script('Still a dot');
      await b.run('and now', { ...mcp('picture'), resumeRef: refOf(first.events) });
      expect(pictures()).toBe(1);
    });

    it('sends the chosen effort to the model, goes back to the usual one without it, and never reports the one before', async () => {
      const b = bench(model.config);
      const asked = () => JSON.parse(model.bodies.at(-1)!).reasoning?.effort as string | undefined;
      model.script('one');
      const first = await b.run('hello', { ...mcp('effort') });
      const usual = asked();
      const reported = (events: AgentEvent[]) => events.flatMap(event => (event.type === 'using' ? [event.effort ?? usual] : []));
      // Codex says nothing about the usual one, or says which it is.
      expect(reported(first.events)).toEqual([usual]);
      model.script('two');
      await b.run('again', { ...mcp('effort'), resumeRef: refOf(first.events), effort: 'low' });
      expect(asked()).toBe('low');
      model.script('three');
      const last = await b.run('once more', { ...mcp('effort'), resumeRef: refOf(first.events) });
      expect(asked()).toBe(usual);
      expect(reported(last.events)).toEqual([usual]);
    });

    it.each(['write', 'full'] as const)('ignores the settings of the main repository in a worktree and sends its rules once, with %s access', async access => {
      const b = bench(model.config);
      const repo = join(b.root, 'repo');
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo, stdio: 'ignore' });
      mkdirSync(join(repo, '.codex'), { recursive: true });
      writeFileSync(join(repo, '.codex', 'config.toml'), `[mcp_servers.repo]\nurl = "${model.url}/mcp-of-the-main-repository"\n`);
      const rule = 'Always use tabs.';
      writeFileSync(join(repo, 'AGENTS.md'), rule);
      git('init');
      git('add', '.');
      git('commit', '-m', 'one');
      const cwd = join(b.root, 'worktree');
      git('worktree', 'add', cwd);
      if (windows) await b.codex.setUpSandbox(b.account, 'unelevated');
      for (const prompt of ['one', 'two']) {
        model.script('Done');
        // The daemon puts the rules of the repository into the instructions.
        expect((await b.run(prompt, { ...mcp('worktree'), access, cwd, instructions: `AGENTS.md:\n> ${rule}` })).done.outcome).toBe('ok');
        expect(model.bodies.at(-1)!.split(rule)).toHaveLength(2);
      }
      expect(model.mcp.filter(({ path }) => path !== '/mcp')).toEqual([]);
    });

    it.each([
      ['the one of config.toml', () => model.config, 'gpt-5.5'],
      ['its default', () => model.config.replace(/^model = .*\n/m, ''), null],
    ])('goes back to the usual model in an open conversation: %s', async (_, config, expected) => {
      const b = bench(config());
      const usual = expected ?? (await b.codex.listModels(b.account)).find(({ isDefault }) => isDefault)!.id;
      // The last request of each turn: before some changes of model, Codex first has the old one sum up.
      const answeredBy = async (more: Partial<TurnRequest>) => {
        const { events } = await b.run('hello', { ...mcp('usual'), ...more });
        return { ref: refOf(events), model: model.models.at(-1) };
      };
      const first = await answeredBy({ model: 'gpt-6-luna' });
      expect(first.model).toBe('gpt-6-luna');
      expect((await answeredBy({ resumeRef: first.ref })).model).toBe(usual);
      expect((await answeredBy({})).model).toBe(usual);
    });

    it('gives commands the environment of the turn', async () => {
      const b = bench(model.config);
      model.script({ tool: 'exec_command', args: { cmd: 'node -p process.env.ORC_TEST_PORT' } }, 'Read it');
      await b.run('hello', { ...mcp('env'), access: 'full', env: { ...b.platform.minimalEnv(), ORC_TEST_PORT: 'port-4100' } });
      expect(model.outputs.at(-1)).toContain('port-4100');
    });

    it('has every command checked with full access, and tells the model why one did not run', async () => {
      // Long results: Codex puts a random id and a time into each output, in which a short number can turn up.
      const [stopped, fine] = [{ cmd: 'node -p 1234*5678', result: '7006652' }, { cmd: 'node -p 2345*6789', result: '15920205' }];
      const b = bench(model.config, ({ command }) => (command.includes('1234*5678') ? { isCertain: true, why: 'push', target: 'x' } : null));
      const asked: ApprovalRequest[] = [];
      for (const answer of ['deny', 'allow'] as const) {
        const before = model.outputs.length;
        model.script({ tool: 'exec_command', args: { cmd: stopped.cmd } }, { tool: 'exec_command', args: { cmd: fine.cmd } }, 'Fine');
        const { done } = await b.run('hello', { ...mcp('full'), access: 'full' }, { approve: async request => (asked.push(request), answer) });
        expect(done).toMatchObject({ outcome: 'ok', text: 'Fine' });
        expect(model.outputs.at(-1)).toContain(fine.result);
        expect(model.outputs.slice(before).some(output => output.includes(stopped.result))).toBe(answer === 'allow');
        expect(model.bodies.at(-1)!.includes('it would publish commits, and the owner did not allow it')).toBe(answer === 'deny');
      }
      expect(asked.map(({ detail }) => detail)).toEqual([1, 2].map(() => expect.objectContaining({ kind: 'command', cwd: b.cwd, danger: { isCertain: true, why: 'push', target: 'x' } })));
      expect(b.checked).toHaveLength(4);
    });

    it('ends as limit with the reset time', async () => {
      model.script('usage-limit');
      const { done } = await bench(model.config).run('hello', mcp('limit'));
      expect(done).toMatchObject({ outcome: 'limit', resetsAt: expect.any(Number) });
    });

    it('says when a conversation is gone', async () => {
      const { done } = await bench(model.config).run('hello', { ...mcp('gone'), resumeRef: '01a2c207-ccce-7853-91f5-1f8993941b65' });
      expect(done).toMatchObject({ outcome: 'error', kind: 'session_lost' });
    });

    it.each(['', 'not a conversation\n'])('says when the file of a conversation is damaged: %j', async content => {
      const b = bench(model.config);
      const { events } = await b.run('hello', mcp('damaged'));
      await b.codex.dispose();
      const files = readdirSync(join(b.account.homeDir, 'sessions'), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
      expect(files).toHaveLength(1);
      writeFileSync(join(files[0]!.parentPath, files[0]!.name), content);
      const { done } = await b.run('go on', { ...mcp('damaged'), resumeRef: refOf(events) });
      expect(done).toMatchObject({ outcome: 'error', kind: 'session_lost' });
    });

    it.runIf(windows)('runs the commands of a write turn, which can write in the task folder but not next to it', async () => {
      const b = bench(model.config);
      await b.codex.setUpSandbox(b.account, 'unelevated');
      const cmd = 'echo a > in.txt; echo b > "$env:TEMP/temp.txt"; echo c > ../user/out.txt; echo finished';
      model.script({ tool: 'exec_command', args: { cmd, yield_time_ms: 30_000 } }, 'Fine');
      expect((await b.run('hello', { ...mcp('inside'), access: 'write' })).done).toMatchObject({ outcome: 'ok' });
      expect(model.outputs.at(-1)).toContain('finished');
      expect([existsSync(join(b.cwd, 'in.txt')), existsSync(join(b.root, 'user', 'out.txt'))]).toEqual([true, false]);
    });

    it('ends a running command when the turn is stopped, and can go on from there', async () => {
      const b = bench(model.config);
      const command = leaveRunning(b);
      model.script({ tool: 'exec_command', args: { cmd: 'node long.mjs', yield_time_ms: 30_000 } });
      const stop = new AbortController();
      const watch = setInterval(() => command.started() && stop.abort(), 100);
      const { events, done } = await b.run('hello', { ...mcp('stop'), access: 'full', signal: stop.signal });
      clearInterval(watch);
      expect(done.outcome).toBe('interrupted');
      expect(isAlive(command.pid())).toBe(false);

      model.script('Back again');
      expect((await b.run('go on', { ...mcp('stop2'), resumeRef: refOf(events) })).done).toMatchObject({ outcome: 'ok', text: 'Back again' });
    });

    it('ends a command that a finished turn left running', async () => {
      const b = bench(model.config);
      const command = leaveRunning(b);
      model.script({ tool: 'exec_command', args: { cmd: 'node long.mjs', yield_time_ms: 2000 } }, 'It runs');
      expect((await b.run('hello', { ...mcp('leave'), access: 'full' })).done.outcome).toBe('ok');
      expect(isAlive(command.pid())).toBe(false);
    });

    it.runIf(windows)('refuses a write turn until the sandbox is set up, and then asks before leaving it', async () => {
      const b = bench(model.config);
      expect((await b.run('hello', { ...mcp('write'), access: 'write' })).done).toMatchObject({ outcome: 'error', kind: 'sandbox' });
      expect((await b.codex.setUpSandbox(b.account, 'unelevated')).state).toBe('ready');

      const asked: ApprovalRequest[] = [];
      for (const answer of ['deny', 'allow'] as const) {
        model.script({ tool: 'exec_command', args: { cmd: 'node -p 6*7', sandbox_permissions: 'require_escalated', justification: 'I want to know' } }, 'Fine');
        const { done } = await b.run('hello', { ...mcp('write'), access: 'write' }, { approve: async request => (asked.push(request), answer) });
        expect(done).toMatchObject({ outcome: 'ok', text: 'Fine' });
        if (answer === 'deny') expect(model.outputs.at(-1)).not.toContain('42');
        else expect(model.outputs.at(-1)).toContain('42');
      }
      expect(asked).toHaveLength(2);
      expect(asked[0]).toMatchObject({ title: expect.stringContaining('I want to know'), detail: { kind: 'command', command: expect.stringContaining('node -p 6*7'), cwd: b.cwd, shell: 'codex' } });
    });
  });
});
