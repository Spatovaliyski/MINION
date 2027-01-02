import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentEvent, Approve, CheckCommand, DoneEvent, ProviderAccount, TurnRequest } from '@orc/contracts';
import { createClaudeProvider, type ClaudeOptions } from '../provider.ts';
import { createTestPlatform } from './platform.ts';

export const FAKE_CLI = fileURLToPath(new URL('./fake-cli.mjs', import.meta.url));
export const TOKEN = 'team-token-that-must-stay-secret';
export const KEY = 'sk-ant-api03-abcdefgh1234';

const PASS = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'HOME', 'USERPROFILE'];

export const createBench = (options: Partial<ClaudeOptions> = {}, checkCommand: CheckCommand = () => null) => {
  // Real path, because Windows can give the temp folder in its short 8.3 form.
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'orc-claude-')));
  const folder = (name: string) => {
    mkdirSync(join(dir, name));
    return join(dir, name);
  };
  const [worktree, home, scratchDir] = [folder('worktree'), folder('account'), folder('scratch')];
  const logFile = join(dir, 'fake.log');
  const fake: Record<string, string> = { FAKE_LOG: logFile };
  const env = () => ({ ...Object.fromEntries(PASS.flatMap(name => (process.env[name] ? [[name, process.env[name]]] : []))), ...fake });

  const { platform, started, running, terminals, left } = createTestPlatform(env);
  const program = { path: FAKE_CLI, version: '2.1.358', source: 'setting' as const };
  const logs: string[] = [];
  const provider = createClaudeProvider({
    commandSandbox: false,
    ...options,
    timing: { stopMs: 200, settleMs: 1000, signInPollMs: 20, confirmMs: 20, contextMs: 200, ...options.timing },
  })({ platform, program: async () => program, scratchDir, checkCommand, isHarmless: () => false, log: (level, message, data) => void logs.push(`${level} ${message} ${JSON.stringify(data)}`) });

  const account: ProviderAccount = { id: 'acc', provider: 'claude', auth: 'subscription', homeDir: home };
  const stop = new AbortController();
  const request = (extra: Partial<TurnRequest> = {}): TurnRequest => ({
    turnId: 'turn',
    account,
    cwd: worktree,
    prompt: 'Do it',
    instructions: 'You are careful.',
    access: 'write',
    mcp: { url: 'http://127.0.0.1:1/mcp', token: TOKEN },
    env: env(),
    signal: stop.signal,
    ...extra,
  });

  return {
    dir,
    worktree,
    home,
    account,
    program,
    provider,
    platform,
    started,
    left,
    running,
    terminals,
    logs,
    stop,
    request,
    /** What the fake CLI does. */
    fake(mode: string, more: Record<string, string> = {}) {
      Object.assign(fake, { FAKE_MODE: mode }, more);
    },
    /** What the fake CLI was given, by kind. */
    seen: (kind: string): any[] =>
      existsSync(logFile)
        ? readFileSync(logFile, 'utf8')
            .trim()
            .split('\n')
            .map(line => JSON.parse(line))
            .filter(entry => entry.kind === kind)
            .map(entry => entry.value)
        : [],
    signedIn: (status: object = { email: 'me@example.com' }) => writeFileSync(join(home, 'fake-login.json'), JSON.stringify(status)),
    /** Leaves the `alive` events out, because it depends on the time how many there are. */
    async run(extra: Partial<TurnRequest> = {}, approve: Approve = async () => 'deny', onEvent: (event: AgentEvent) => void = () => {}) {
      const events: AgentEvent[] = [];
      for await (const event of provider.run(request(extra), approve)) {
        if (event.type !== 'alive') events.push(event);
        onEvent(event);
      }
      return events;
    },
    async cleanUp() {
      await provider.dispose();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
};
export type Bench = ReturnType<typeof createBench>;

/** Also checks the rule that holds for every turn: one `done`, and nothing after it. */
export const doneOf = (events: AgentEvent[]): DoneEvent => {
  const done = events.filter(event => event.type === 'done');
  if (done.length !== 1 || events.at(-1) !== done[0]) throw new Error(`Expected one done at the end: ${JSON.stringify(events)}`);
  return done[0]!;
};

export const until = async (condition: () => boolean, ms = 8000): Promise<void> => {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error('Timed out');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};
