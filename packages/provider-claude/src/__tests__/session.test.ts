import type { HookInput } from '@anthropic-ai/claude-agent-sdk';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { ApprovalRequest } from '@orc/contracts';
import { isInside } from '../guard.ts';
import { appSecrets, turnOptions, type TurnLaunch } from '../session.ts';

const createCalls = (mcp: TurnLaunch['request']['mcp'] = { url: '', token: '' }) => {
  const asked: ApprovalRequest[] = [];
  const abort = new AbortController();
  const launch: TurnLaunch = {
    exe: '', env: {}, child: {} as TurnLaunch['child'], abort, commandSandbox: false, dataDir: '/data', tempDir: '/data/temp', checkCommand: () => null, isHarmless: () => false,
    approve: async request => (asked.push(request), 'deny'),
    request: {
      turnId: 'turn', cwd: '/work', prompt: '', instructions: '', access: 'write', env: {}, signal: abort.signal,
      account: { id: 'a', provider: 'claude', auth: 'subscription', homeDir: '/home' }, mcp,
    },
  };
  const options = turnOptions(launch);
  const hook = async (name: 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure', id: string, cwd: string) => {
    const input = { hook_event_name: name, tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: id, cwd } as HookInput;
    for (const { hooks } of options.hooks?.[name] ?? []) for (const call of hooks) await call(input, id, { signal: abort.signal });
  };
  const folderAsked = async (id: string) => {
    await options.canUseTool!('Bash', { command: 'ls' }, { signal: abort.signal, toolUseID: id, requestId: id });
    const detail = asked.at(-1)!.detail;
    return detail.kind === 'command' ? detail.cwd : undefined;
  };
  return { launch, options, asked, hook, folderAsked };
};

it('gives every question the folder of its own call', async () => {
  const { hook, folderAsked } = createCalls();
  await hook('PreToolUse', 'one', '/work');
  await hook('PreToolUse', 'two', '/work/src');
  expect([await folderAsked('two'), await folderAsked('one')]).toEqual(['/work/src', '/work']);
});

it('keeps the folder of a call only until it was asked about or has run', async () => {
  const { hook, folderAsked } = createCalls();
  for (const id of ['asked', 'ran', 'failed']) await hook('PreToolUse', id, '/work');
  await folderAsked('asked');
  await hook('PostToolUse', 'ran', '/work');
  await hook('PostToolUseFailure', 'failed', '/work');
  expect([await folderAsked('asked'), await folderAsked('ran'), await folderAsked('failed')]).toEqual([null, null, null]);
});

it('refuses every tool in a turn that only answers, without asking anybody', async () => {
  const { options, asked } = createCalls(null);
  const signal = new AbortController().signal;
  for (const tool of ['Read', 'Bash', 'mcp__orc__get_board']) {
    const input = { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { file_path: '/work/a' }, tool_use_id: tool, cwd: '/work' } as HookInput;
    const answer = await options.hooks!.PreToolUse![0]!.hooks[0]!(input, tool, { signal });
    expect(answer).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
    expect(await options.canUseTool!(tool, {}, { signal, toolUseID: tool, requestId: tool })).toMatchObject({ behavior: 'deny' });
  }
  expect(asked).toEqual([]);
});

it('keeps every key and login of the app from the commands of an agent, except what it needs of its own account', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orc-secrets-'));
  const at = (...names: string[]) => join(dataDir, ...names);
  try {
    for (const name of ['mine', 'other', 'third']) mkdirSync(at('accounts', name), { recursive: true });
    const denied = appSecrets(dataDir, { homeDir: at('accounts', 'mine') });
    expect(denied.toSorted()).toEqual([at('accounts', 'other'), at('accounts', 'third'), at('home-network.json'), at('link-identity.json'), ...['', '-shm', '-wal'].map(end => at(`minion.db${end}`))].toSorted());

    const { request, ...launch } = createCalls().launch;
    const { sandbox } = turnOptions({ ...launch, request: { ...request, account: { ...request.account, homeDir: at('accounts', 'mine') } }, commandSandbox: true, dataDir });
    expect(sandbox?.filesystem?.denyRead).toEqual(expect.arrayContaining(denied));
    expect(sandbox?.filesystem?.denyRead).not.toContain(at('accounts', 'mine'));
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it('opens to the commands of work for another computer only its own task, and nothing else of the app', () => {
  const dataDir = join(tmpdir(), 'orc-data');
  const at = (...names: string[]) => join(dataDir, ...names);
  const { request, ...rest } = createCalls().launch;
  const mine = at('link', 'pc', 'project');
  const launch: TurnLaunch = {
    ...rest, exe: at('programs', 'claude'), commandSandbox: true, dataDir, tempDir: at('scratch', 'mine', 'lent-1'),
    request: { ...request, cwd: join(mine, 'work', 't1'), repoDir: join(mine, 'repo'), isLent: true, account: { ...request.account, homeDir: at('accounts', 'mine') } },
  };
  const readsOf = (one: TurnLaunch) => {
    const { denyRead, allowRead } = turnOptions(one).sandbox!.filesystem!;
    return { denyRead, allowRead };
  };
  const reads = readsOf(launch);
  expect(reads).toEqual({
    denyRead: [dataDir, at('accounts', 'mine')],
    allowRead: [join(mine, 'work', 't1'), join(mine, 'repo'), at('accounts', 'mine', 'shell-snapshots'), at('scratch', 'mine', 'lent-1'), at('programs', 'claude')],
  });
  // What is open wins over what is closed, so none of it may hold or lie in something secret.
  const secrets = [
    at('accounts', 'mine', '.credentials.json'), at('accounts', 'mine', 'api-key'), at('accounts', 'mine', 'anthropic'), at('accounts', 'mine', '.claude.json'), at('accounts', 'mine', 'projects'), at('accounts', 'other'), at('minion.db'), at('link-identity.json'), at('home-network.json'),
    at('worktrees'), at('scratch', 'mine'), join(mine, 'work', 't2'), join(mine, 'incoming'), at('link', 'pc', 'other'), at('link', 'laptop'),
  ];
  for (const secret of secrets) {
    expect([secret, reads.allowRead!.some(open => isInside(secret, open) || isInside(open, secret) && !isInside(launch.tempDir, secret))]).toEqual([secret, false]);
    expect([secret, isInside(secret, dataDir)]).toEqual([secret, true]);
  }
  // One that is installed elsewhere needs no word of its own.
  expect(readsOf({ ...launch, exe: '/usr/local/bin/claude' }).allowRead).toEqual(reads.allowRead!.slice(0, -1));

  const signIn = ['.credentials.json', 'api-key', 'anthropic'].map(name => `${at('accounts', 'mine')}/${name}`);
  const ours = { ...launch, request: { ...launch.request, isLent: false } };
  expect(readsOf(ours)).toEqual({ denyRead: [...signIn, ...appSecrets(dataDir, { homeDir: at('accounts', 'mine') })], allowRead: undefined });
});
