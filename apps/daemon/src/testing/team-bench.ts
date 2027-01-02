/** A team in the real daemon: both providers simulated, everything else real, and a clock that tests can move. */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { LEAD_ROLE, MESSAGE_BATCH_MS, type Id, type ModelChoice, type Ms, type NewTask, type NewVideo, type ProviderId, type TaskRecord, type TaskState, type ToolName } from '@orc/contracts';
import { sampleModels, type FakeScript, type FakeStep } from '@orc/provider-fake';
import { emitProject } from '../emit.ts';
import type { Looking } from '../looking.ts';
import type { VideosOptions } from '../pictures/videos.ts';
import type { Watching } from '../watching.ts';
import { makeRepo, send, startBench, testPlatform, type Bench } from './bench.ts';
import { runGit } from './git.ts';

export const CLAUDE = 'acc-claude';
export const CODEX = 'acc-codex';

export interface ToolAnswer {
  ok: boolean;
  /** Parsed when it is JSON, else the text of the error. */
  value: any;
}

export interface TeamBench extends Bench {
  tasks(projectId?: Id): TaskRecord[];
  task(id: Id): TaskRecord;
  /** Makes a task the way the owner does. Default: for the backend role. */
  addTask(input?: Partial<Omit<NewTask, 'id' | 'createdAt' | 'model' | 'effort' | 'leadReviews' | 'runsOn' | 'pictures'>> & { model?: string; runsOn?: Id; effort?: string; leadReviews?: boolean; pictures?: string[]; video?: NewVideo }): Promise<Id>;
  /** Gives a role these accounts, the preferred one first, each with its model and effort. */
  bind(role: string, bindings: [Id, ModelChoice, effort?: string][], projectId?: Id): Promise<void>;
  inState(id: Id, ...states: TaskState[]): Promise<TaskRecord>;
  /** Waits, and lets the time go by that the app would otherwise wait for more messages. */
  until<T>(what: string, read: () => T | null | undefined | false, ms?: number): Promise<T>;
  /** Moves the clock and has everything looked at again. */
  pass(ms: Ms): void;
  git(...args: string[]): Promise<string>;
  /** Writes files into the owner's checkout and commits them. */
  commit(files: Record<string, string>): Promise<void>;
  /** A second project with the same roles and accounts. */
  addProject(name: string): Promise<{ projectId: Id; repo: string }>;
  /** Calls a tool as the agent whose turn runs, over the real route. The same `requestId` is a repeat. */
  call(sessionId: Id, tool: ToolName, input: Record<string, unknown>, requestId?: number): Promise<ToolAnswer>;
  /** What every agent was told so far, of both providers. */
  prompts(match?: RegExp): string[];
}

/** An agent that says it started and then does nothing, so that a test can act in its place. */
export const idle: FakeStep[] = [{ type: 'text', text: 'Ready' }, { type: 'hang' }];
export const worker = (...steps: FakeStep[]): FakeScript => ({ name: 'worker', match: { role: 'worker' }, steps });
export const manager = (...steps: FakeStep[]): FakeScript => ({ name: 'manager', match: { role: 'lead' }, steps });
export const write = (file: string, content = 'Written by an agent\n'): FakeStep => ({ type: 'write', path: file, content });
export const submit = (summary = 'Did it'): FakeStep => ({ type: 'mcp', tool: 'submit_result', input: { summary }, required: true });
export const say = (text: string): FakeStep => ({ type: 'text', text });

export interface TeamOptions {
  delayScale?: number;
  /** By role, instead of backend on Codex and frontend on Claude. */
  bindings?: Record<string, Id[]>;
  lead?: Id[];
  /** Of every account of a worker's role. Default: the provider's own choice. */
  model?: ModelChoice;
  /** As in `Overrides`. */
  commandMs?: number;
  looking?: Looking;
  watching?: Watching;
  videos?: VideosOptions;
}

export const startTeam = async (scripts: FakeScript[], { delayScale = 0, bindings = { backend: [CODEX], frontend: [CLAUDE] }, lead = [CLAUDE], model = null, commandMs, looking, watching, videos }: TeamOptions = {}): Promise<TeamBench> => {
  let offset = 0;
  const clock = () => Date.now() + offset;
  const bench = (await startBench(scripts, { delayScale, fake: { clock }, overrides: { clock, ...(commandMs !== undefined && { commandMs }), ...(looking && { looking }), ...(watching && { watching }), ...(videos && { videos }) } })) as TeamBench;
  const tokens = new Map<Id, { url: string; token: string }>();
  let requests = 0;

  const watch = (): void => {
    for (const provider of ['claude', 'codex'] satisfies ProviderId[]) {
      const fake = bench.fakes[provider];
      const { run } = fake;
      fake.run = (request, approve) => {
        tokens.set(request.turnId, request.mcp!);
        return run(request, approve);
      };
    }
  };
  watch();

  const { store } = bench.app;
  store.tx(w => {
    w.createAccount({ id: CODEX, alias: 'Codex', provider: 'codex', auth: 'subscription', homeDir: path.join(bench.dir, 'codex-home'), sandbox: 'ready', createdAt: clock() });
    w.updateAccount(CODEX, { status: 'ready', identity: 'b@example.com', models: [...sampleModels.codex] });
    w.updateAccount(CLAUDE, { models: [...sampleModels.claude] });
  });
  const bind: TeamBench['bind'] = async (name, bound, id = bench.projectId) => {
    const isLead = name === LEAD_ROLE;
    const title = isLead ? 'Manager' : `${name.slice(0, 1).toUpperCase()}${name.slice(1)}`;
    const bindings = bound.map(([accountId, model, effort], rank) => ({ accountId, rank, model, effort }));
    await bench.browser.call('saveRole', { params: { id, name }, body: { title, access: isLead ? 'read' : 'write', instructions: isLead ? '' : `Rules of ${name}`, bindings } });
  };
  const staff = async (id: Id): Promise<void> => {
    for (const { name } of bench.app.store.read.roles(id)) {
      if (name !== LEAD_ROLE && !(name in bindings)) await bench.browser.call('deleteRole', { params: { id, name } });
    }
    await bind(LEAD_ROLE, lead.map(accountId => [accountId, null]), id);
    for (const [name, ids] of Object.entries(bindings)) await bind(name, ids.map(accountId => [accountId, model]), id);
  };
  await staff(bench.projectId);

  const { restart } = bench;
  return Object.assign(bench, {
    restart: async () => {
      await restart();
      watch();
    },
    tasks: (projectId = bench.projectId) => bench.app.store.read.tasks({ projectId }),
    task: (id: Id) => bench.app.store.read.task(id)!,
    bind,
    addTask: async (input = {}) => {
      const { projectId = bench.projectId, ...rest } = input;
      const task = await bench.browser.call('createTask', { params: { id: projectId }, body: { title: 'A task', brief: 'Do something', acceptance: 'It is done', role: 'backend', ...rest } });
      return task.id;
    },
    inState: (id: Id, ...states: TaskState[]) => bench.until(`task ${id} in ${states.join(' or ')}`, () => states.includes(bench.task(id).state) && bench.task(id)),
    pass: (ms: Ms) => {
      offset += ms;
      const { store } = bench.app;
      store.tx(w => emitProject(w, bench.projectId, clock()));
    },
    // Long, because it only costs time when something is wrong, and a busy computer is not.
    until: async (what, read, ms = 90_000) => {
      const end = Date.now() + ms;
      for (let tries = 1; ; tries++) {
        const found = read();
        if (found) return found;
        if (Date.now() > end) throw new Error(`Timed out waiting for ${what}. Tasks: ${JSON.stringify(bench.app.store.read.tasks({}).map(({ title, state, lastError }) => [title, state, lastError]))}`);
        await sleep(20);
        if (tries % 10 === 0) bench.pass(MESSAGE_BATCH_MS + 1000);
      }
    },
    git: (...args: string[]) => runGit(testPlatform(bench.dir), bench.repo, ...args),
    commit: async (files: Record<string, string>) => {
      for (const [name, text] of Object.entries(files)) writeFileSync(path.join(bench.repo, name), text);
      await bench.git('add', '--all');
      await bench.git('commit', '--quiet', '-m', 'By the owner');
    },
    addProject: async (name: string) => {
      const repo = path.join(bench.dir, name);
      await makeRepo(testPlatform(bench.dir), repo);
      const { id } = await bench.browser.call('addProject', { body: { rootPath: repo } });
      await staff(id);
      return { projectId: id, repo };
    },
    call: async (sessionId: Id, tool: ToolName, input: Record<string, unknown>, requestId = ++requests) => {
      const turn = bench.app.store.read.lastTurn(sessionId);
      const token = tokens.get(turn?.id ?? '')?.token;
      const answer = await send(bench.app.port, {
        method: 'POST',
        path: '/mcp',
        host: `127.0.0.1:${bench.app.port}`,
        headers: { accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
        body: { jsonrpc: '2.0', id: requestId, method: 'tools/call', params: { name: tool, arguments: input } },
      });
      if (answer.status !== 200) return { ok: false, value: `HTTP ${answer.status}` };
      const { result, error } = answer.json as { result?: { isError?: boolean; content: { text: string }[] }; error?: { message: string } };
      if (!result) return { ok: false, value: error?.message };
      const text = result.content.map(part => part.text).join('');
      try {
        return { ok: result.isError !== true, value: JSON.parse(text) };
      } catch {
        return { ok: result.isError !== true, value: text };
      }
    },
    prompts: (match = /(?:)/) => [...bench.fakes.claude.turns, ...bench.fakes.codex.turns].map(turn => turn.request.prompt).filter(prompt => match.test(prompt)),
  } satisfies Partial<TeamBench>);
};
