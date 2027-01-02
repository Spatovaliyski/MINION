import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyTurnText, type AgentEvent, type ApprovalRequest, type Danger, type PassOn, type TurnRequest } from '@orc/contracts';
import { createBench, isAlive, type Bench } from '../testing/bench.ts';

const benches: Bench[] = [];
const bench = (...args: Parameters<typeof createBench>): Bench => {
  const made = createBench(...args);
  benches.push(made);
  return made;
};
afterEach(async () => {
  await Promise.all(benches.splice(0).map(made => made.close()));
});

const ofType = <T extends AgentEvent['type']>(events: AgentEvent[], type: T) => events.filter((event): event is Extract<AgentEvent, { type: T }> => event.type === type);
const allowWrites = (b: Bench) => b.codex.setUpSandbox(b.account, 'unelevated');
const until = async (condition: () => boolean, ms = 5000) => {
  for (const end = Date.now() + ms; !condition(); ) {
    if (Date.now() > end) throw new Error('Waited too long');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};

describe('a turn', () => {
  it('streams text, reports tools and ends with the final answer', async () => {
    const b = bench();
    const { events, done } = await b.run('run a command and an mcp tool');
    expect(done).toEqual({ type: 'done', outcome: 'ok', text: 'All done' });

    const blocks = new Map<string, { text: string; final: boolean }>();
    for (const event of events) {
      if (event.type === 'text_delta') blocks.set(event.block, applyTurnText(blocks.get(event.block), { text: event.text, final: false }));
    }
    const complete = ofType(events, 'text').map(({ block, text }) => [block, { text, final: false }]);
    expect([...blocks]).toEqual(complete);
    expect(ofType(events, 'text').map(({ text }) => text)).toEqual(['Working on it', 'All done']);
    expect(ofType(events, 'tool').map(({ name, phase, ok }) => [name, phase, ok])).toEqual([
      ['shell', 'start', undefined],
      ['shell', 'end', true],
      ['mcp__orc__get_task', 'start', undefined],
      ['mcp__orc__get_task', 'end', true],
    ]);
    expect(ofType(events, 'session')).toHaveLength(1);
  });

  it('starts threads with subagents off, only our tools approved, and the repository untrusted', async () => {
    const b = bench();
    await b.run('hello', { model: 'gpt-test', env: { ...b.platform.minimalEnv(), PORT: '4100' } });
    const { params } = b.received('thread/start')[0]!;
    expect(params).toMatchObject({ cwd: b.cwd, model: 'gpt-test', sandbox: 'read-only', approvalPolicy: 'never', developerInstructions: 'You are a test role.' });
    expect(params.config).toMatchObject({
      agents: { enabled: false },
      project_doc_max_bytes: 0,
      features: { apps: false, plugins: false, remote_plugin: false, tool_suggest: false },
      model_reasoning_summary: 'auto',
      mcp_servers: { orc: { url: 'http://127.0.0.1:9/mcp', http_headers: { Authorization: 'Bearer secret-token-1' }, default_tools_approval_mode: 'approve', required: true } },
      projects: { [b.cwd]: { trust_level: 'untrusted' } },
      shell_environment_policy: { set: { PORT: '4100' } },
    });
  });

  it('gives pictures to the model as data, after the prompt', async () => {
    const b = bench();
    await b.run('hello', { images: [{ type: 'image/png', data: 'aGVsbG8=' }] });
    expect(b.received('turn/start').map(({ params }) => params.input)).toEqual([
      [
        { type: 'text', text: 'hello', text_elements: [] },
        { type: 'image', url: 'data:image/png;base64,aGVsbG8=' },
      ],
    ]);
  });

  it('asks for the chosen effort with the turn, and for none when nothing is chosen', async () => {
    const b = bench();
    await b.run('hello', { effort: 'low' });
    await b.run('again');
    expect(b.received('turn/start').map(({ params }) => params.effort)).toEqual(['low', undefined]);
  });

  it('says what the turn runs with, and an effort only where none was asked for', async () => {
    const b = bench();
    const using = async (more: Partial<TurnRequest>) => (await b.run('hello', more)).events.filter(({ type }) => type === 'using');
    expect(await using({ model: 'gpt-6-luna', effort: 'low' })).toEqual([{ type: 'using', model: 'gpt-6-luna' }]);
    expect(await using({})).toEqual([{ type: 'using', model: 'gpt-6.1-sol', effort: 'medium' }]);
  });

  it('starts a turn that only answers without any server, command or search', async () => {
    const b = bench();
    expect((await b.run('hello', { mcp: null })).done.outcome).toBe('ok');
    expect(b.received('thread/start')[0]!.params.config).toMatchObject({
      mcp_servers: {},
      web_search: 'disabled',
      features: { shell_tool: false, unified_exec: false, view_image: false, image_generation: false, apps: false, plugins: false },
    });
  });

  it.each([
    ['a picture', 'imageGeneration'],
    ['a command', 'shell'],
    ['an mcp tool', 'mcp__orc__get_task'],
  ])('ends a turn that only answers when it uses %s', async (prompt, name) => {
    const { events, done } = await bench().run(prompt, { mcp: null });
    expect(ofType(events, 'tool')[0]).toMatchObject({ name, phase: 'start' });
    expect(done).toMatchObject({ outcome: 'error', text: expect.stringContaining(name) });
  });

  it('lets other turns go on after an item of an unknown kind', async () => {
    const { events, done } = await bench().run('a picture');
    expect(ofType(events, 'tool')).toEqual([]);
    expect(done.outcome).toBe('ok');
  });

  it('resumes with the new token and settings, although the thread is still loaded', async () => {
    const b = bench();
    const first = await b.run('hello');
    const { ref } = ofType(first.events, 'session')[0]!;
    const second = await b.run('which token', { resumeRef: ref, access: 'full', mcp: { url: 'http://127.0.0.1:9/mcp', token: 'token-2' } });
    expect(ofType(second.events, 'text')[0]?.text).toBe('Bearer token-2');
    expect(ofType(second.events, 'session')[0]?.ref).toBe(ref);
    expect(second.done.outcome).toBe('ok');
    expect(b.starts()).toBe(1);
  });

  it('names the usual model when a conversation goes on without one, because Codex would keep the last', async () => {
    const b = bench();
    const { events } = await b.run('hello', { model: 'gpt-6-luna' });
    const { ref } = ofType(events, 'session')[0]!;
    await b.run('go on', { resumeRef: ref });
    await b.run('go on', { resumeRef: ref, model: 'gpt-6-astra' });
    expect(b.received('thread/resume').map(({ params }) => params.model)).toEqual(['gpt-6.1-sol', 'gpt-6-astra']);
    // A new one gets it by itself.
    await b.run('hello');
    expect(b.received('thread/start').at(-1)?.params.model).toBeNull();
  });

  it('goes on with the last model when Codex does not say which one is usual', async () => {
    const b = bench({ flags: ['strange-models'] });
    const { events } = await b.run('hello');
    const { done } = await b.run('go on', { resumeRef: ofType(events, 'session')[0]!.ref });
    expect(done.outcome).toBe('ok');
    expect(b.logs.join()).toContain('which model is the usual one');
  });

  it('passes on the plan of this turn, and again with what it has used', async () => {
    const { events } = await bench().run('plan');
    expect(ofType(events, 'todo')).toEqual([
      { type: 'todo', steps: [{ text: 'Step 1', state: 'doing' }, { text: 'Step 2', state: 'open' }] },
      { type: 'todo', steps: [{ text: 'Step 1', state: 'done' }, { text: 'Step 2', state: 'doing' }] },
    ]);
    expect(ofType((await bench().run('hello')).events, 'todo')).toEqual([]);
  });

  it('offers the tool for the plan only when it is asked for', async () => {
    const b = bench();
    await b.run('hello', { hasTodo: true });
    await b.run('hello');
    expect(b.received('thread/start').map(({ params }) => params.config.tools)).toEqual([true, false].map(enabled => ({ update_plan: { enabled } })));
  });

  it('counts the tokens of this turn only, although Codex counts the whole conversation', async () => {
    const b = bench();
    const usage = { inputTokens: 100, cachedTokens: 700, cacheWriteTokens: 200, outputTokens: 20 };
    const first = await b.run('count');
    expect(first.done).toMatchObject({ outcome: 'ok', usage });
    const resumeRef = ofType(first.events, 'session')[0]!.ref;
    const second = await b.run('count', { resumeRef });
    expect(second.done.usage).toEqual(usage);
    // Twice the total by now, but the conversation is as large as its last request.
    expect(second.done.context).toEqual({ used: 1020, window: 258_400 });
    // Known up to where it was stopped.
    const stop = new AbortController();
    const { done } = await b.run('count, then wait', { resumeRef, signal: stop.signal }, { onEvent: event => event.type === 'text_delta' && stop.abort() });
    expect(done).toMatchObject({ outcome: 'interrupted', usage });
    expect((await b.run('hello')).done.usage).toBeUndefined();
  });

  it('names no tokens when it cannot know what was before the turn', async () => {
    const b = bench({ flags: ['silent-count'] });
    const { events } = await b.run('count');
    expect((await b.run('count', { resumeRef: ofType(events, 'session')[0]!.ref })).done.usage).toBeUndefined();
  });

  it.each(['unknown', 'empty', 'damaged'])('says when the conversation is %s', async state => {
    const { done } = await bench().run('hello', { resumeRef: `thread-${state}` });
    expect(done).toMatchObject({ outcome: 'error', kind: 'session_lost' });
  });

  it('runs several turns in one process', async () => {
    const b = bench();
    const results = await Promise.all([b.run('one'), b.run('two', { turnId: 'turn2' })]);
    expect(results.map(({ done }) => done.outcome)).toEqual(['ok', 'ok']);
    expect(b.starts()).toBe(1);
  });

  it('shows that it is alive while the model thinks, but not more than once per second', async () => {
    const { events } = await bench().run('think');
    const alive = ofType(events, 'alive').length;
    expect(alive).toBeGreaterThanOrEqual(2);
    expect(alive).toBeLessThanOrEqual(4);
  });

  it('tells what a command prints while it runs, and why Codex tries again', async () => {
    const { events } = await bench().run('chatty build, then think');
    expect(ofType(events, 'output').map(({ text }) => text)).toEqual(['one\n', 'two\n']);
    expect(ofType(events, 'tool').at(-1)).toMatchObject({ phase: 'end', ok: true, output: 'one\ntwo\n' });
    expect(ofType(events, 'activity').map(({ activity }) => activity)).toEqual([{ kind: 'retrying', why: 'overloaded', until: null }, { kind: 'thinking' }]);
  });

  it('passes a message on to the running turn, and refuses it once that is over', async () => {
    const b = bench();
    const became: string[] = [];
    let passOn: PassOn | undefined;
    await b.run('think', { onOpen: pass => void (passOn = pass, pass({ text: 'Use pnpm', images: [{ type: 'image/png', data: 'AA' }] }).then(how => became.push(how))) });
    expect(became).toEqual(['read']);
    expect(b.received('turn/steer').map(({ params }) => params.input)).toEqual([[{ type: 'text', text: 'Use pnpm', text_elements: [] }, { type: 'image', url: 'data:image/png;base64,AA' }]]);
    expect(await passOn!({ text: 'Too late' })).toBe('refused');
    expect(b.received('turn/steer')).toHaveLength(1);
  });

  it('ends a turn that uses a connector or another foreign tool', async () => {
    const b = bench();
    const { done } = await b.run('use a connector');
    expect(done).toMatchObject({ outcome: 'error', kind: 'other', text: expect.stringContaining('mcp__codex_apps__gmail_send') });
    expect(b.received('turn/interrupt')).toHaveLength(1);
  });

  it('survives lines and notifications it does not understand', async () => {
    const b = bench();
    expect((await b.run('garbage')).done.outcome).toBe('ok');
    expect(b.logs.join()).toContain('not JSON');
  });

  it('does not start when Codex cannot reach our tools', async () => {
    const { done } = await bench({ flags: ['no-mcp'] }).run('hello');
    expect(done).toMatchObject({ outcome: 'error', kind: 'other', text: expect.stringContaining('no tools') });
  });

  it('never shows the token', async () => {
    const b = bench();
    await b.run('hello');
    expect(b.logs.join()).not.toContain('secret-token');
  });
});

describe('the sandbox', () => {
  it('stops a write turn that would silently be read-only', async () => {
    const b = bench();
    expect(await b.codex.sandbox(b.account)).toEqual({ state: 'needs_setup', note: expect.stringContaining('not set up') });
    const { events, done } = await b.run('hello', { access: 'write' });
    expect(done).toMatchObject({ outcome: 'error', kind: 'sandbox' });
    expect(events).toHaveLength(1);
    expect(b.received('turn/start')).toHaveLength(0);
  });

  it('can be set up without administrator approval', async () => {
    const b = bench();
    expect(await allowWrites(b)).toEqual({ state: 'ready', note: null });
    expect(b.received('windowsSandbox/setupStart')).toHaveLength(0);
    expect((await b.run('hello', { access: 'write' })).done.outcome).toBe('ok');
    expect(b.received('thread/start')[0]?.params).toMatchObject({ sandbox: 'workspace-write', approvalPolicy: 'on-request', approvalsReviewer: 'user' });
    expect(readFileSync(join(b.account.homeDir, 'config.toml'), 'utf8')).toContain('cli_auth_credentials_store = "file"');
  });

  it('stays on when Codex reviews what it asks for, also in a resumed thread', async () => {
    const b = bench();
    await allowWrites(b);
    const { events } = await b.run('hello', { access: 'write', isAutoReviewed: true });
    const { ref } = ofType(events, 'session')[0]!;
    await b.run('hello', { access: 'write', resumeRef: ref });
    await b.run('hello', { access: 'read', isAutoReviewed: true });
    const [first, read] = b.received('thread/start').map(({ params }) => params);
    expect(first).toMatchObject({ sandbox: 'workspace-write', approvalPolicy: 'on-request', approvalsReviewer: 'auto_review' });
    expect(b.received('thread/resume')[0]?.params).toMatchObject({ approvalsReviewer: 'user' });
    expect(read).toMatchObject({ approvalPolicy: 'never', approvalsReviewer: 'user' });
  });

  it('is ready only after a command was kept inside its folder, asked once per program', async () => {
    const b = bench();
    await allowWrites(b);
    expect(await b.codex.sandbox(b.account)).toEqual({ state: 'ready', note: null });
    expect(b.received('command/exec')).toHaveLength(1);
    expect(b.received('command/exec')[0]?.params.sandboxPolicy).toMatchObject({ type: 'workspaceWrite', networkAccess: false });
    b.program.version = '0.181.0';
    expect((await b.codex.sandbox(b.account)).state).toBe('ready');
    expect(b.received('command/exec')).toHaveLength(2);
    expect(readdirSync(b.root).sort()).toEqual(['home', 'scratch', 'user', 'work']);
    expect(readdirSync(join(b.root, 'scratch'))).toEqual(['codex-temp-acc1']);
  });

  it.each([
    ['leaky-sandbox', 'could write outside'],
    ['dead-sandbox', 'exit code 1'],
  ])('is not ready with a %s', async (flag, note) => {
    const b = bench({ flags: [flag] });
    expect(await allowWrites(b)).toEqual({ state: 'needs_setup', note: expect.stringContaining(note) });
    expect(readdirSync(b.root).sort()).toEqual(['home', 'scratch', 'user', 'work']);
  });

  it('reports a declined administrator prompt and changes nothing', async () => {
    const b = bench({ flags: ['no-admin'] });
    await expect(b.codex.setUpSandbox(b.account, 'elevated')).rejects.toThrow('The prompt was declined');
    expect(b.received('config/value/write')).toHaveLength(0);
  });

  it('is not changed while a turn runs', async () => {
    const b = bench();
    const stop = new AbortController();
    await b.run('wait', { signal: stop.signal }, {
      onEvent: event => {
        if (event.type === 'text_delta') void expect(b.codex.setUpSandbox(b.account, 'unelevated')).rejects.toMatchObject({ code: 'busy' }).finally(() => stop.abort());
      },
    });
  });

  it('needs no setup outside Windows', async () => {
    const b = bench({ flags: ['unix'] });
    expect((await b.codex.sandbox(b.account)).state).toBe('ready');
    expect((await b.codex.setUpSandbox(b.account, 'elevated')).state).toBe('ready');
    expect(b.received('windowsSandbox/readiness')).toHaveLength(0);
  });
});

describe('approvals', () => {
  it('asks the owner and passes the answer on', async () => {
    const b = bench();
    await allowWrites(b);
    const asked: ApprovalRequest[] = [];
    const run = (answer: 'allow' | 'deny') => b.run('may I run', { access: 'write' }, { approve: async request => (asked.push(request), answer) });
    expect(ofType((await run('allow')).events, 'text')[0]?.text).toBe('pushed');
    // Declined, not cancelled: the turn goes on.
    const denied = await run('deny');
    expect(ofType(denied.events, 'text')[0]?.text).toBe('not pushed: {"decision":"decline"}');
    expect(denied.done.outcome).toBe('ok');
    expect(asked[0]).toMatchObject({ turnId: 'turn1', title: expect.stringContaining('I need the network'), detail: { kind: 'command', command: "pwsh -Command 'git push'", cwd: b.cwd, shell: 'codex' } });
  });

  describe('with full access', () => {
    const danger: Danger = { isCertain: true, why: 'push', target: null };
    const full = { access: 'full' as const };
    const answers = (events: AgentEvent[]) => ofType(events, 'text')[0]?.text;

    it('has Codex ask about every command, and lets one run that nothing speaks against', async () => {
      const b = bench();
      const approve = vi.fn(async () => 'deny' as const);
      expect(answers((await b.run('may I run', full, { approve })).events)).toBe('pushed');
      expect(answers((await b.run('may I edit', full, { approve })).events)).toBe('{"decision":"accept"}');
      expect(approve).not.toHaveBeenCalled();
      expect(b.received('thread/start')[0]?.params).toMatchObject({ sandbox: 'danger-full-access', approvalPolicy: 'untrusted', approvalsReviewer: 'user' });
      expect(b.checked).toEqual([
        { shell: 'codex', command: "pwsh -Command 'git push'", cwd: b.cwd, root: b.cwd, tempDir: join(b.root, 'scratch', 'codex-temp-acc1'), accountDir: b.account.homeDir, isDirect: false },
      ]);
    });

    it('waits for the owner when the check finds something, and tells the agent why', async () => {
      const b = bench({ check: () => danger });
      const asked: ApprovalRequest[] = [];
      const run = (answer: 'allow' | 'deny') => b.run('may I run', full, { approve: async request => (asked.push(request), answer) });
      expect(answers((await run('allow')).events)).toBe('pushed');
      expect(b.received('turn/steer')).toEqual([]);
      const denied = await run('deny');
      expect(answers(denied.events)).toBe('not pushed: {"decision":"decline"}');
      expect(denied.done.outcome).toBe('ok');
      expect(asked[1]?.detail).toEqual({ kind: 'command', command: "pwsh -Command 'git push'", cwd: b.cwd, shell: 'codex', says: 'I need the network', danger });
      expect(b.received('turn/steer')[0]?.params.input[0].text).toContain('it would publish commits, and the owner did not allow it');
    });

    it('tells the agent what the Manager wrote when it declined a command', async () => {
      const b = bench({ check: () => ({ isCertain: false, why: 'unknown_target', target: '$X' }) });
      expect(answers((await b.run('may I run', full, { approve: async () => ({ refused: 'The Manager declined it and wrote:\n> Name the folder' }) })).events)).toBe('not pushed: {"decision":"decline"}');
      expect(b.received('turn/steer').map(({ params }) => params.input[0].text)).toEqual(['MINION stopped your last command. The Manager declined it and wrote:\n> Name the folder']);
    });

    it('refuses what can not be checked, and asks about what is no command', async () => {
      const b = bench({
        check: () => {
          throw new Error('broken');
        },
      });
      const approve = vi.fn(async () => 'deny' as const);
      expect(answers((await b.run('may I run', full, { approve })).events)).toContain('decline');
      expect(approve).not.toHaveBeenCalled();
      expect(answers((await b.run('type into it', full, { approve })).events)).toContain('decline');
      expect(approve).toHaveBeenCalledOnce();
    });

    it('does not start when Codex would not ask', async () => {
      const { done, events } = await bench({ flags: ['never-asks'] }).run('may I run', full);
      expect(done).toMatchObject({ outcome: 'error', text: expect.stringContaining('would not let MINION check') });
      expect(ofType(events, 'text')).toEqual([]);
    });
  });

  it('adds what the check finds to a question of a turn with a sandbox', async () => {
    const b = bench({ check: () => ({ isCertain: false, why: 'unknown_target', target: '$X' }) });
    await allowWrites(b);
    const asked: ApprovalRequest[] = [];
    await b.run('may I run', { access: 'write' }, { approve: async request => (asked.push(request), 'deny') });
    expect(asked[0]?.detail).toMatchObject({ danger: { why: 'unknown_target', target: '$X' } });
  });

  it('names no shell for a command that asks for more than to run', async () => {
    const b = bench();
    await allowWrites(b);
    const asked: ApprovalRequest[] = [];
    await b.run('may I run with more rights', { access: 'write' }, { approve: async request => (asked.push(request), 'deny') });
    expect(asked[0]?.detail).toStrictEqual({ kind: 'command', command: "pwsh -Command 'git push'", cwd: b.cwd, says: 'I need the network' });
  });

  it('shows which files a change is about', async () => {
    const b = bench();
    await allowWrites(b);
    const asked: ApprovalRequest[] = [];
    const { events } = await b.run('may I edit', { access: 'write' }, { approve: async request => (asked.push(request), 'allow') });
    expect(asked[0]?.detail).toEqual({ kind: 'file_change', files: [{ path: join(b.cwd, 'src', 'a.ts'), diff: '+hello' }] });
    expect(ofType(events, 'text')[0]?.text).toBe('{"decision":"accept"}');
  });

  it('declines what nobody can judge or was not meant to ask', async () => {
    const b = bench();
    await allowWrites(b);
    const approve = async () => {
      throw new Error('must not be asked');
    };
    expect(ofType((await b.run('may I edit nameless', { access: 'write' }, { approve })).events, 'text')[0]?.text).toContain('decline');
    expect(ofType((await b.run('may I run', { access: 'read' }, { approve })).events, 'text')[0]?.text).toContain('decline');
  });

  it('withdraws the question when Codex no longer waits', async () => {
    const b = bench();
    await allowWrites(b);
    let withdrawn = false;
    const { done } = await b.run('may I run withdraw', { access: 'write' }, {
      approve: ({ signal }) => new Promise(resolve => signal.addEventListener('abort', () => ((withdrawn = true), resolve('deny')))),
    });
    expect(done.outcome).toBe('ok');
    expect(withdrawn).toBe(true);
  });

  it('withdraws the question when the turn is stopped', async () => {
    const b = bench();
    await allowWrites(b);
    const stop = new AbortController();
    const { done } = await b.run('may I run', { access: 'write', signal: stop.signal }, {
      approve: ({ signal }) =>
        new Promise(resolve => {
          signal.addEventListener('abort', () => resolve('deny'));
          stop.abort();
        }),
    });
    expect(done.outcome).toBe('interrupted');
  });

  it('answers every other request in a valid shape', async () => {
    const { events } = await bench().run('every request');
    expect(JSON.parse(ofType(events, 'text')[0]!.text)).toEqual({
      'item/permissions/requestApproval': { permissions: {}, scope: 'turn' },
      'item/tool/requestUserInput': { answers: {} },
      'mcpServer/elicitation/request': { action: 'decline', content: null, _meta: null },
      'item/tool/call': { contentItems: [{ type: 'inputText', text: expect.any(String) }], success: false },
      execCommandApproval: { decision: { denied: { rejection: expect.any(String) } } },
      'account/chatgptAuthTokens/refresh': { error: -32601 },
      'something/new': { error: -32601 },
    });
  });
});

describe('failures', () => {
  it('ends a used-up account as limit with the time it resets', async () => {
    const { events, done } = await bench().run('usage limit');
    expect(done).toMatchObject({ outcome: 'limit', model: null, text: 'You have hit your usage limit.' });
    const reset = done.outcome === 'limit' ? done.resetsAt : null;
    expect(reset).toBeGreaterThan(Date.now() + 3_500_000);
    expect(ofType(events, 'quota')[0]?.windows[0]).toMatchObject({ label: '5h', usedPct: 100 });
  });

  it('names the model when only its own limit is used up', async () => {
    const { done } = await bench().run('usage limit of one model', { model: 'gpt-5.3-codex-spark' });
    expect(done).toMatchObject({ outcome: 'limit', model: 'gpt-5.3-codex-spark' });
    // Of its two windows the later one.
    expect(done.outcome === 'limit' && done.resetsAt).toBeGreaterThan(Date.now() + 86_000_000);
  });

  it('leaves the reset time open when nobody knows it', async () => {
    expect((await bench().run('usage limit, no numbers')).done).toMatchObject({ outcome: 'limit', resetsAt: null, model: null });
  });

  it.each([
    ['overloaded', 'overloaded'],
    ['expired login', 'auth'],
  ])('%s', async (prompt, kind) => {
    expect((await bench().run(prompt)).done).toMatchObject({ outcome: 'error', kind });
  });

  it('reports a crash for every turn on the process, and starts a new one next time', async () => {
    const b = bench();
    const [waiting, crashed] = await Promise.all([b.run('wait'), b.run('crash', { turnId: 'turn2' })]);
    expect(waiting.done).toMatchObject({ outcome: 'error', kind: 'process' });
    expect(crashed.done).toMatchObject({ outcome: 'error', kind: 'process', text: expect.stringContaining('3') });
    expect((await b.run('hello')).done.outcome).toBe('ok');
    expect(b.starts()).toBe(2);
  });

  // An `interrupted` that nobody asked for is tried again without counting, so this would go round forever.
  it('calls it a failure when Codex does not answer the start of a turn', { timeout: 40_000 }, async () => {
    const b = bench();
    const { done } = await b.run('no answer');
    expect(done).toMatchObject({ outcome: 'error', kind: 'process', text: expect.stringContaining('did not answer') });
    expect((await b.run('hello')).done.outcome).toBe('ok');
    expect(b.starts()).toBe(2);
  });

  it('calls it a failure when the safety check of Codex ends the turn', async () => {
    const b = bench();
    await allowWrites(b);
    const { done } = await b.run('refused too often', { access: 'write', isAutoReviewed: true });
    expect(done).toMatchObject({ outcome: 'error', kind: 'other', text: expect.stringContaining('safety check') });
  });

  it('ends a Codex that writes a line without end', async () => {
    const b = bench();
    expect((await b.run('endless line')).done).toMatchObject({ outcome: 'error', kind: 'process', text: expect.stringContaining('too long') });
    expect((await b.run('hello')).done.outcome).toBe('ok');
  });

  it('explains why Codex does not start', async () => {
    const b = bench({ flags: ['broken'] });
    expect((await b.run('hello')).done).toMatchObject({ outcome: 'error', kind: 'process', text: 'Codex could not start: Error loading config.toml: unknown key `modle`' });
    await expect(b.codex.whoAmI(b.account)).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('refuses a version that is too old', async () => {
    const b = bench();
    b.program.version = '0.150.0';
    expect((await b.run('hello')).done).toMatchObject({ outcome: 'error', kind: 'process', text: expect.stringContaining('too old') });
    expect(b.starts()).toBe(0);
  });

  it('uses an updated program as soon as the account is idle', async () => {
    const b = bench();
    await b.run('hello');
    b.program.version = '0.181.0';
    await b.run('hello');
    expect(b.starts()).toBe(2);
  });
});

describe('stopping', () => {
  it('does nothing for a turn that was stopped before it began', async () => {
    const b = bench();
    const { events } = await b.run('hello', { signal: AbortSignal.abort() });
    expect(events).toEqual([expect.objectContaining({ outcome: 'interrupted' })]);
    expect(b.starts()).toBe(0);
  });

  it.each([0, 30, 150, 400])('ends as interrupted when stopped %i ms in', async ms => {
    const b = bench();
    const { done } = await b.run('wait', { signal: AbortSignal.timeout(ms) });
    expect(done.outcome).toBe('interrupted');
  });

  it('keeps the process and the other turns when nothing is left running', async () => {
    const b = bench();
    const stop = new AbortController();
    const other = b.run('wait', { turnId: 'turn2', signal: AbortSignal.timeout(2500) });
    await b.run('wait', { signal: stop.signal }, { onEvent: event => event.type === 'text_delta' && stop.abort() });
    expect((await b.run('hello')).done.outcome).toBe('ok');
    expect((await other).done.outcome).toBe('interrupted');
    expect(b.starts()).toBe(1);
  });

  it('ends a command that would go on after the interrupt', async () => {
    const b = bench();
    const stop = new AbortController();
    const { events, done } = await b.run('long command', { signal: stop.signal }, { onEvent: event => event.type === 'tool' && event.phase === 'start' && stop.abort() });
    expect(done.outcome).toBe('interrupted');
    expect(isAlive(Number(readFileSync(join(b.account.homeDir, 'command.pid'), 'utf8')))).toBe(false);
    expect(ofType(events, 'tool').at(-1)).toMatchObject({ phase: 'end', ok: false });
    const { ref } = ofType(events, 'session')[0]!;
    expect((await b.run('hello', { resumeRef: ref })).done.outcome).toBe('ok');
  });

  it('interrupts the other turns of the account when only ending the process stops a command', async () => {
    const b = bench();
    const stop = new AbortController();
    const other = b.run('wait', { turnId: 'turn2' });
    await b.run('long command', { signal: stop.signal }, { onEvent: event => event.type === 'tool' && event.phase === 'start' && stop.abort() });
    expect((await other).done).toMatchObject({ outcome: 'interrupted', text: expect.stringContaining('another turn of this account was stopped') });
  });

  it('ends the process when Codex ignores the interrupt', { timeout: 30_000 }, async () => {
    const b = bench();
    const stop = new AbortController();
    const { done } = await b.run('deaf', { signal: stop.signal }, { onEvent: event => event.type === 'text_delta' && stop.abort() });
    expect(done.outcome).toBe('interrupted');
    expect((await b.run('hello')).done.outcome).toBe('ok');
    expect(b.starts()).toBe(2);
  });

  it('stops the turn when nobody reads its events any more', async () => {
    const b = bench();
    for await (const event of b.codex.run(b.request('wait'), async () => 'deny')) if (event.type === 'text_delta') break;
    expect(b.received('turn/interrupt')).toHaveLength(1);
  });

  it('does not let a finished turn leave a command behind', async () => {
    const b = bench();
    const { done } = await b.run('leave a server');
    expect(done.outcome).toBe('ok');
    expect(isAlive(Number(readFileSync(join(b.account.homeDir, 'command.pid'), 'utf8')))).toBe(false);
  });

  it('interrupts running turns on dispose and can be used again', async () => {
    const b = bench();
    const { done } = await b.run('wait', {}, { onEvent: event => event.type === 'text_delta' && void b.codex.dispose(b.account.id) });
    expect(done).toMatchObject({ outcome: 'interrupted', text: expect.stringContaining('the app ended Codex') });
    expect((await b.run('hello')).done.outcome).toBe('ok');
  });
});

describe('one login, one user', () => {
  it('runs checks one after another, and a turn after the checks before it', async () => {
    const b = bench({ flags: ['slow'] });
    const order: string[] = [];
    const note = (name: string) => () => order.push(name);
    await Promise.all([
      b.codex.whoAmI(b.account).then(note('who')),
      // It would end the process in which the others still wait for their answer.
      allowWrites(b).then(note('set up')),
      b.codex.whoAmI(b.account).then(note('who again')),
      b.run('hello').then(({ done }) => order.push(done.outcome)),
    ]);
    expect(order).toEqual(['who', 'set up', 'who again', 'ok']);
  });

  it('answers checks during a turn in the same process, but changes nothing under it', async () => {
    const b = bench();
    const stop = new AbortController();
    const waiting = b.run('wait', { signal: stop.signal });
    await until(() => b.received('turn/start').length === 1);
    expect(await b.codex.whoAmI(b.account)).toBeNull();
    await expect(b.codex.signOut(b.account)).rejects.toMatchObject({ code: 'busy' });
    await expect(b.codex.startSignIn(b.account, 'terminal')).rejects.toMatchObject({ code: 'busy' });
    stop.abort();
    await waiting;
    expect(b.starts()).toBe(1);
  });

  it('says busy instead of waiting for the owner to sign in', async () => {
    const b = bench({ flags: ['no-login'] });
    const signIn = await b.codex.startSignIn(b.account, 'browser');
    await expect(b.codex.whoAmI(b.account)).rejects.toMatchObject({ code: 'busy' });
    signIn.cancel();
    expect(await b.codex.whoAmI(b.account)).toBeNull();
  });

  it('can sign in again after a sign-in that could not start', async () => {
    const b = bench({ flags: ['odd-url', 'no-login'] });
    await expect(b.codex.startSignIn(b.account, 'browser')).rejects.toMatchObject({ code: 'unavailable' });
    await expect(b.codex.startSignIn(b.account, 'browser')).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('quota', () => {
  it('reads every window', async () => {
    const b = bench();
    await (await b.codex.startSignIn(b.account, 'browser')).finished;
    expect((await b.codex.readQuota(b.account)).map(({ label, usedPct }) => [label, usedPct])).toEqual([
      ['5h', 12],
      ['weekly', 60],
    ]);
  });

  it('passes updates on once and skips empty ones', async () => {
    const { events } = await bench().run('quota');
    expect(ofType(events, 'quota')).toEqual([{ type: 'quota', windows: [expect.objectContaining({ label: '5h', usedPct: 42.5 })] }]);
  });

  it('fails when signed out, and has nothing for a key', async () => {
    const b = bench();
    await expect(b.codex.readQuota(b.account)).rejects.toMatchObject({ code: 'unauthorized' });
    expect(await b.codex.readQuota({ ...b.account, id: 'acc2', auth: 'api_key' })).toEqual([]);
  });
});

describe('signing in', () => {
  it.each([[[]], [['fast-login']]])('with the browser %j', async flags => {
    const b = bench({ flags });
    expect(await b.codex.whoAmI(b.account)).toBeNull();
    const signIn = await b.codex.startSignIn(b.account, 'browser');
    expect(signIn.url).toBe('https://auth.openai.com/oauth/authorize?state=1');
    expect(await signIn.finished).toBe(true);
    expect(await b.codex.whoAmI(b.account)).toEqual({ label: 'someone@example.com', plan: 'plus', expiresAt: null });
    await b.codex.signOut(b.account);
    expect(await b.codex.whoAmI(b.account)).toBeNull();
    expect(b.logs.join()).not.toContain('state=1');
  });

  it('reports a failure and a cancel', async () => {
    const failing = bench({ flags: ['failed-login'] });
    expect(await (await failing.codex.startSignIn(failing.account, 'browser')).finished).toBe(false);
    const waiting = bench({ flags: ['no-login'] });
    const signIn = await waiting.codex.startSignIn(waiting.account, 'browser');
    signIn.cancel();
    expect(await signIn.finished).toBe(false);
    await until(() => waiting.received('account/login/cancel').length === 1);
  });

  it('ends an open sign-in on dispose', async () => {
    const b = bench({ flags: ['no-login'] });
    const { finished } = await b.codex.startSignIn(b.account, 'browser');
    await b.codex.dispose();
    expect(await finished).toBe(false);
  });

  it('refuses another address than the one of OpenAI, and a shared keyring', async () => {
    const odd = bench({ flags: ['odd-url', 'no-login'] });
    await expect(odd.codex.startSignIn(odd.account, 'browser')).rejects.toMatchObject({ code: 'unavailable' });
    const shared = bench({ flags: ['keyring'] });
    await expect(shared.codex.startSignIn(shared.account, 'browser')).rejects.toMatchObject({ code: 'conflict' });
    expect(shared.received('account/login/start')).toHaveLength(0);
  });

  it('has no other Codex running while it signs in in a terminal', async () => {
    const b = bench();
    await b.codex.whoAmI(b.account);
    const pid = Number(readFileSync(join(b.account.homeDir, 'starts.txt'), 'utf8').trim());
    const { cancel } = await b.codex.startSignIn(b.account, 'terminal');
    expect(isAlive(pid)).toBe(false);
    cancel();
  });

  it('in a terminal, and then knows the new login', { timeout: 30_000 }, async () => {
    const b = bench();
    const { url, finished } = await b.codex.startSignIn(b.account, 'terminal');
    expect(url).toBeNull();
    expect(b.terminals).toEqual([{ exe: b.program.path, args: ['login'], env: expect.objectContaining({ CODEX_HOME: b.account.homeDir }) }]);
    writeFileSync(join(b.account.homeDir, 'fake-login.json'), JSON.stringify({ type: 'chatgpt', email: null, planType: 'unknown', workspaceName: 'Work' }));
    expect(await finished).toBe(true);
    expect(await b.codex.whoAmI(b.account)).toEqual({ label: 'ChatGPT account (Work)', plan: null, expiresAt: null });
  });

  it('can cancel a sign-in in a terminal', async () => {
    const b = bench();
    const { finished, cancel } = await b.codex.startSignIn(b.account, 'terminal');
    cancel();
    expect(await finished).toBe(false);
  });

  it('with a key, which is shown only by its end', async () => {
    const b = bench({ auth: 'api_key' });
    await b.codex.signInWithKey(b.account, 'sk-test-1234567890wxyz');
    expect(await b.codex.whoAmI(b.account)).toEqual({ label: 'API key ending in wxyz', plan: null, expiresAt: null });
    const refused = b.codex.signInWithKey(b.account, 'sk-bad-key-abcd');
    await expect(refused).rejects.toMatchObject({ code: 'unavailable', message: expect.not.stringContaining('sk-bad') });
  });

  it('keeps the two kinds of account apart', async () => {
    const b = bench();
    await expect(b.codex.signInWithKey(b.account, 'sk-test-1234')).rejects.toMatchObject({ code: 'invalid' });
    await (await b.codex.startSignIn(b.account, 'browser')).finished;
    expect(await b.codex.whoAmI({ ...b.account, id: 'acc2', auth: 'api_key' })).toBeNull();
  });

  it('throws when the answer makes no sense', async () => {
    const b = bench({ flags: ['strange-account'] });
    await expect(b.codex.whoAmI(b.account)).rejects.toThrow();
  });
});
