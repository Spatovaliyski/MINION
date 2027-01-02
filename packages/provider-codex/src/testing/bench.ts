import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPlatform } from '@orc/platform';
import type { AgentEvent, Approve, CheckCommand, CommandToCheck, DoneEvent, Platform, ProgramInfo, ProviderAccount, ProviderAdapter, TurnRequest } from '@orc/contracts';
import { createCodexProvider } from '../index.ts';

/** One for all, because it keeps a helper process that is slow to start. Its data folder is never used. */
const real = createPlatform({ dataDir: join(tmpdir(), 'orc-codex-unused') });

const FAKE = fileURLToPath(new URL('./fake-app-server.ts', import.meta.url));

const deny: Approve = async () => 'deny';

type Received = { id?: number; method?: string; params?: any; result?: any };

export interface Bench {
  codex: ProviderAdapter;
  platform: Platform;
  account: ProviderAccount;
  root: string;
  cwd: string;
  program: ProgramInfo;
  terminals: { exe: string; args: string[]; env: Record<string, string> }[];
  logs: string[];
  /** What `checkCommand` was asked. */
  checked: CommandToCheck[];
  /** Everything the fake got, in order. */
  received(method?: string): Received[];
  starts(): number;
  request(prompt: string, more?: Partial<TurnRequest>): TurnRequest;
  /** Runs a turn to its end. `onEvent` can act while it runs. */
  run(prompt: string, more?: Partial<TurnRequest>, options?: { approve?: Approve; onEvent?(event: AgentEvent): void }): Promise<{ events: AgentEvent[]; done: DoneEvent }>;
  close(): Promise<void>;
}

const quietly = async (remove: () => void) => {
  // Windows can hold a folder for a moment after the process that used it has ended.
  for (let attempt = 0; ; attempt += 1) {
    try {
      return remove();
    } catch (error) {
      if (attempt === 20) throw error;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
};

export const collect = async (events: AsyncIterable<AgentEvent>, onEvent?: (event: AgentEvent) => void) => {
  const all: AgentEvent[] = [];
  for await (const event of events) {
    all.push(event);
    onEvent?.(event);
  }
  const done = all.at(-1);
  if (done?.type !== 'done') throw new Error('The turn ended without a done event');
  return { events: all, done };
};

/** With `exe` it uses that program. Otherwise the fake, started with `flags`. */
export const createBench = ({ flags = [], exe, auth = 'subscription', check = () => null }: { flags?: string[]; exe?: ProgramInfo; auth?: ProviderAccount['auth']; check?: CheckCommand } = {}): Bench => {
  const root = mkdtempSync(join(tmpdir(), 'orc-codex-'));
  const [homeDir, cwd, scratchDir, userDir] = ['home', 'work', 'scratch', 'user'].map(name => join(root, name)) as [string, string, string, string];
  for (const folder of [homeDir, cwd, scratchDir, userDir]) mkdirSync(folder);

  const terminals: Bench['terminals'] = [];
  const front = exe ? [] : [FAKE, ...flags.map(flag => `--${flag}`)];
  const platform: Platform = {
    ...real,
    // So that nothing below the real user folder, such as ~/.codex, can be found by accident.
    minimalEnv: extra => real.minimalEnv({ USERPROFILE: userDir, HOME: userDir, ...extra }),
    spawn: (path, args, options) => real.spawn(path, [...front, ...args], options),
    exec: (path, args, options) => real.exec(path, [...front, ...args], options),
    openTerminal: async (path, args, { env }) => void terminals.push({ exe: path, args, env }),
  };
  const program = exe ?? { path: process.execPath, version: '0.180.0', source: 'setting' as const };
  const logs: string[] = [];
  const checked: Bench['checked'] = [];
  const codex = createCodexProvider({
    platform,
    program: async () => ({ ...program }),
    scratchDir,
    isHarmless: () => false,
    checkCommand: command => {
      checked.push(command);
      return check(command);
    },
    log: (level, message, data) => void logs.push(`${level}: ${message} ${JSON.stringify(data ?? {})}`),
  });
  const account: ProviderAccount = { id: 'acc1', provider: 'codex', auth, homeDir };

  const received: Bench['received'] = method => {
    const path = join(homeDir, 'received.jsonl');
    const lines = existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : [];
    return lines.map(line => JSON.parse(line) as Received).filter(message => method === undefined || message.method === method);
  };
  const request: Bench['request'] = (prompt, more) => ({
    turnId: 'turn1',
    account,
    cwd,
    prompt,
    instructions: 'You are a test role.',
    access: 'read',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 'secret-token-1' },
    env: platform.minimalEnv(),
    signal: new AbortController().signal,
    ...more,
  });

  return {
    codex,
    platform,
    account,
    root,
    cwd,
    program,
    terminals,
    logs,
    checked,
    received,
    starts: () => (existsSync(join(homeDir, 'starts.txt')) ? readFileSync(join(homeDir, 'starts.txt'), 'utf8').trim().split('\n').length : 0),
    request,
    run: (prompt, more, { approve = deny, onEvent } = {}) => collect(codex.run(request(prompt, more), approve), onEvent),
    close: async () => {
      await codex.dispose();
      await quietly(() => rmSync(root, { recursive: true, force: true }));
    },
  };
};

export const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
