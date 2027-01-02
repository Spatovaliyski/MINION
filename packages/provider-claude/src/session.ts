import { query, type EffortLevel, type HookCallback, type Options, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { APP_SLUG, DANGER_REASONS, MCP_SERVER_NAME, type Approve, type CheckCommand, type Danger, type IsHarmless, type ProviderAccount, type TurnRequest } from '@orc/contracts';
import { checkToolCall, dangerOf, isInside, TEAM_TOOLS, toolsFor } from './guard.ts';
import type { Child } from './spawn.ts';
import { approvalDetail } from './translate.ts';

export interface Launch {
  exe: string;
  env: Record<string, string>;
  child: Child;
}

const baseOptions = ({ exe, env, child }: Launch) =>
  ({
    pathToClaudeCodeExecutable: exe,
    spawnClaudeCodeProcess: options => child.spawn(options),
    env,
    // Nothing from the worktree, the project or the user's own folder: hooks and settings of a
    // repository would run without a trust question.
    settingSources: [],
    strictMcpConfig: true,
    skills: [],
  }) satisfies Options;

/** For a turn that only answers. Claude Code isn't offered any tool then, so this is the second lock. */
const NO_TOOLS = { decision: 'deny', reason: 'This turn has no tools. Answer with text only.' } as const;

/** Has to be said for a resumed session: without a model it goes on with the one it was saved with. */
const USUAL_MODEL = 'default';

export interface TurnLaunch extends Launch {
  request: TurnRequest;
  approve: Approve;
  /** Limit what commands can write. Only where Claude Code has a sandbox. */
  commandSandbox: boolean;
  /** The app's own folder. */
  dataDir: string;
  tempDir: string;
  checkCommand: CheckCommand;
  isHarmless: IsHarmless;
  abort: AbortController;
}

export const turnOptions = (launch: TurnLaunch): Options => {
  const { request, approve, abort } = launch;
  const { access, cwd, mcp, isDirect = false, isLent = false, hasTodo = false } = request;
  const isAutoReviewed = access === 'write' && request.isAutoReviewed === true;
  const model = request.model ?? (request.resumeRef ? USUAL_MODEL : undefined);
  const guarded = { access, isDirect, isLent, hasTodo, root: cwd, accountDir: request.account.homeDir, dataDir: launch.dataDir, tempDir: launch.tempDir, checkCommand: launch.checkCommand };
  // The shell keeps its folder between commands. Only the hook is told which one it is, and the
  // question for the owner comes after it, with the same call id.
  const checked = new Map<string, { folder: string | null; danger: Danger | null }>();
  const forget: HookCallback = async input => {
    if ('tool_use_id' in input && input.tool_use_id) checked.delete(input.tool_use_id);
    return {};
  };

  return {
    ...baseOptions(launch),
    cwd,
    abortController: abort,
    ...(request.resumeRef ? { resume: request.resumeRef } : {}),
    ...(model ? { model } : {}),
    // Newer levels than the SDK's type knows, too. One that Claude Code doesn't have gives a warning and the usual effort.
    ...(request.effort !== undefined ? { effort: request.effort as EffortLevel } : {}),
    systemPrompt: { type: 'preset', preset: 'claude_code', append: request.instructions },
    tools: mcp ? toolsFor(access, isDirect, hasTodo) : [],
    allowedTools: mcp ? [`${TEAM_TOOLS}*`] : [],
    ...(access === 'full'
      ? { permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true }
      : { permissionMode: isAutoReviewed ? 'auto' : access === 'write' ? 'acceptEdits' : 'default' }),
    // Behind a gateway without that check the owner decides, in place of a refusal nobody sees.
    ...(isAutoReviewed ? { askWhenAutoModeCannotCheck: true } : {}),
    includePartialMessages: true,
    // Prompts contain text from other agents, so `@file` and `/command` in them stay plain text.
    verbatimPrompts: true,
    mcpServers: mcp
      ? {
          [MCP_SERVER_NAME]: {
            type: 'http',
            url: mcp.url,
            headers: { Authorization: `Bearer ${mcp.token}` },
            // Otherwise an agent has to search for submit_result before it can see it.
            alwaysLoad: true,
          },
        }
      : {},
    // Tells when the agent has read a message that came during the turn.
    ...(request.onOpen ? { extraArgs: { 'replay-user-messages': null } } : {}),
    // The other way of sending them puts the token on the command line.
    mcpServersDelivery: 'initialize',
    ...(launch.commandSandbox && access === 'write'
      ? {
          sandbox: { enabled: true, failIfUnavailable: true, filesystem: { denyWrite: gitFolders(cwd, isDirect), ...(isLent ? lentReads(launch) : { denyRead: [...accountSecrets(request.account), ...appSecrets(launch.dataDir, request.account)] }) } },
          // Holds no secrets, and the oldest supported version can't read it from stdin.
          settingsDelivery: 'argv' as const,
        }
      : {}),
    hooks: {
      PreToolUse: [
        {
          hooks: [
            async input => {
              if (input.hook_event_name !== 'PreToolUse') return {};
              // An error in a hook would let the call through.
              const verdict = !mcp ? NO_TOOLS : await checkToolCall(guarded, input.tool_name, input.tool_input, input.cwd || null).catch(
                () => ({ decision: 'deny', reason: 'The call could not be checked.' }) as const,
              );
              if (verdict?.decision !== 'deny') checked.set(input.tool_use_id, { folder: input.cwd || null, danger: verdict?.danger ?? null });
              if (!verdict) return {};
              return {
                hookSpecificOutput: {
                  hookEventName: 'PreToolUse',
                  permissionDecision: verdict.decision,
                  permissionDecisionReason: verdict.reason,
                },
              };
            },
          ],
        },
      ],
      // For the calls nobody is asked about.
      PostToolUse: [{ hooks: [forget] }],
      PostToolUseFailure: [{ hooks: [forget] }],
    },
    canUseTool: async (tool, input, { signal, title, toolUseID, suppressAlwaysAllowRule }) => {
      const known = checked.get(toolUseID);
      checked.delete(toolUseID);
      if (!mcp) return { behavior: 'deny', message: NO_TOOLS.reason };
      // The hook has refused these already. Not even full access or the owner may let one through.
      if (tool.startsWith('mcp__') && !tool.startsWith(TEAM_TOOLS)) return { behavior: 'deny', message: `${tool} is not available here.` };
      // Team tools are allowed above already. The owner must never be asked about them.
      if (tool.startsWith(TEAM_TOOLS)) return { behavior: 'allow', decisionClassification: 'config' };
      const folder = known?.folder ?? null;
      let danger: Danger | null;
      try {
        danger = known ? known.danger : dangerOf(guarded, tool, input, folder);
      } catch {
        return { behavior: 'deny', message: 'The command could not be checked, so it did not run.' };
      }
      if (access === 'full' && !danger) return { behavior: 'allow', decisionClassification: 'config' };
      const ended = AbortSignal.any([signal, abort.signal]);
      const detail = approvalDetail(tool, input, folder);
      // `suppressAlwaysAllowRule`: Claude Code itself is not sure what the command says.
      if (!danger && !suppressAlwaysAllowRule && detail.kind === 'command' && detail.shell !== undefined && launch.isHarmless({ ...guarded, shell: detail.shell, command: detail.command, cwd: detail.cwd })) return { behavior: 'allow', decisionClassification: 'config' };
      if (suppressAlwaysAllowRule && detail.kind === 'command') delete detail.shell;
      if (danger && detail.kind === 'command') detail.danger = danger;
      const answer = await approve({
        turnId: request.turnId,
        title: title ?? `Claude wants to use ${tool}`,
        detail,
        signal: ended,
      }).catch(() => 'deny' as const);
      if (answer === 'allow' && !ended.aborted) return { behavior: 'allow' };
      if (typeof answer === 'object') return { behavior: 'deny', message: `This command did not run. ${answer.refused}` };
      return { behavior: 'deny', message: danger ? stoppedText(danger) : 'Denied by the owner.' };
    },
  };
};

/** Without the target: the agent knows its command. */
const stoppedText = ({ why }: Danger): string => `This command did not run: ${DANGER_REASONS[why]}, and the owner did not allow it. Do not try the same in another way. Go on without it, and say so in your result if something is left open.`;

/**
 * What of Git's own folder no command may change. The owner can ask an agent without a team for a commit, so
 * there it is only what Git would run or obey later, outside the sandbox.
 */
const gitFolders = (cwd: string, isDirect: boolean): string[] => (isDirect ? ['.git/hooks', '.git/config'] : ['.git']).map(name => `${cwd}/${name}`);

const accountSecrets = (account: ProviderAccount): string[] => ['.credentials.json', 'api-key', 'anthropic'].map(name => `${account.homeDir}/${name}`);

/**
 * What of MINION's own folder no command may read: the keys that other computers and phones know this one by, the database, and the
 * logins of the other accounts. Each of those by its name, because the agent needs the folder of its own.
 */
export const appSecrets = (dataDir: string, { homeDir }: Pick<ProviderAccount, 'homeDir'>): string[] => {
  const accounts = join(dataDir, 'accounts');
  let names: string[] = [];
  try {
    names = readdirSync(accounts);
  } catch {
    // None yet.
  }
  const files = ['link-identity.json', 'home-network.json', `${APP_SLUG}.db`, `${APP_SLUG}.db-wal`, `${APP_SLUG}.db-shm`];
  return [...files.map(name => join(dataDir, name)), ...names.map(name => join(accounts, name)).filter(folder => relative(folder, homeDir) !== '')];
};

/**
 * What commands may read of MINION's own folder when they work for another computer: nothing but what is named here. So a folder that is
 * made later stays closed too. `allowRead` wins over `denyRead`, whichever is the longer path, so nothing open may hold something secret:
 * never the folder of the account, which has its sign-in and the conversations of everybody.
 */
export const lentReads = ({ request: { cwd, repoDir, account }, dataDir, tempDir, exe }: Pick<TurnLaunch, 'request' | 'dataDir' | 'tempDir' | 'exe'>) => ({
  denyRead: [dataDir, account.homeDir],
  allowRead: [
    cwd,
    // The Git data of the worktree is there.
    ...(repoDir === undefined ? [] : [repoDir]),
    // Claude Code begins each command with the state of the shell that it keeps there.
    join(account.homeDir, 'shell-snapshots'),
    // For this work alone, see `tempDirOf`.
    tempDir,
    // Its search commands are Claude Code itself, which MINION may have installed in its own folder.
    ...(isInside(exe, dataDir) ? [exe] : []),
  ],
});

/** Starts Claude Code without sending it a prompt, so it answers questions about the account and uses no quota. */
export const openStatusSession = (launch: Launch, cwd: string) => {
  let release = () => {};
  const held = new Promise<void>(resolve => (release = resolve));
  async function* noPrompt(): AsyncGenerator<SDKUserMessage> {
    await held;
  }
  const session = query({ prompt: noPrompt(), options: { ...baseOptions(launch), cwd, tools: [], persistSession: false } });
  return {
    session,
    close: () => {
      release();
      session.close();
    },
  };
};
