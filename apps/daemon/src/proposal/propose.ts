import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { schedule } from '@orc/core';
import {
  LEAD_ROLE,
  OrcError,
  PROPOSAL_TIMEOUT_MS,
  type AccountView,
  type DoneEvent,
  type EarlierRole,
  type Id,
  type MachineLimits,
  type Ms,
  type ProjectScan,
  type ProposalAccount,
  type ProposalProblem,
  type ProposedRole,
  type ProviderAdapter,
  type ProviderId,
  type Sha,
  type SlowScan,
  type TeamProposal,
} from '@orc/contracts';
import { worktreeEnv, type CommittedFiles, type Git } from '@orc/git';
import type { Accounts } from '../accounts/accounts.ts';
import { forProvider } from '../accounts/records.ts';
import type { Core } from '../core.ts';
import { emitAccount, emitQuota } from '../emit.ts';
import type { Handlers } from '../http/routes.ts';
import { describeError } from '../log.ts';
import { scratchFolder } from '../machine/agentTemp.ts';
import type { Locate } from '../projects/locate.ts';
import { rolesWithTasks } from '../projects/projects.ts';
import { redact } from '../redact.ts';
import { applyToAccount } from '../turns/outcome.ts';
import { readAnswer } from './answer.ts';
import { PROPOSAL_INSTRUCTIONS, proposalPrompt } from './prompt.ts';
import { teamFromScan } from './rules.ts';
import { scanProject } from './scan.ts';

const MAX_REASON = 300;
/** Below what a browser waits for an answer. */
const SCAN_TIMEOUT_MS = 25_000;
/** Many times longer than any allowed answer. An agent that never ends its answer must not fill the memory. */
const MAX_ANSWER = 200_000;

export interface Proposals {
  handlers: Handlers;
  /** Ends the turn that is going on, if there is one. */
  stop(): Promise<void>;
}

export interface ProposalParts {
  core: Core;
  providers: Record<ProviderId, ProviderAdapter>;
  accounts: Pick<Accounts, 'hold'>;
  git: Pick<Git, 'head'>;
  committed: CommittedFiles;
  locate: Locate;
  limits(): MachineLimits;
  /** For tests. */
  timeoutMs?: Ms;
  scanMs?: Ms;
}

type Folder = { rootPath: string; baseBranch?: string | undefined };

interface Question {
  account: ProposalAccount;
  stopping: AbortController;
}

interface Found {
  root: string;
  branch: string;
  sha: Sha;
  /** Of the folder, for the agent. */
  name: string;
  scan: ProjectScan;
}

const publicAccount = ({ id, alias, provider, auth }: ProposalAccount): ProposalAccount => ({ id, alias, provider, auth });

const usage = ({ readings }: AccountView): number => Math.max(0, ...readings.map(reading => (reading.model === null ? (reading.usedPct ?? 0) : 0)));

/** A subscription before a key, which costs money, then the one that has the most left. */
const byPreference = (a: AccountView, b: AccountView): number =>
  Number(a.auth === 'api_key') - Number(b.auth === 'api_key') || usage(a) - usage(b);

/** Suggests a team for a folder that is no project yet. It stores nothing: the owner's choice comes with `addProject`. */
export const createProposals = ({ core, providers, accounts, git, committed, locate, limits, timeoutMs = PROPOSAL_TIMEOUT_MS, scanMs = SCAN_TIMEOUT_MS }: ProposalParts): Proposals => {
  const { store, clock, newId, platform, log, dataDir } = core;
  /** The question that is open. One at a time: a second click must not cost a second turn. */
  let current: Question | null = null;
  /** The app is closing. */
  const closing = new AbortController();
  /** The question comes right after the scan the owner has seen, so it needs no second one. */
  let latest: Found | null = null;
  /** Also those that were stopped and whose program is still ending. */
  const turns = new Set<Promise<unknown>>();

  const lookAt = async (folder: Folder): Promise<Found> => {
    const { root, branch } = await locate(folder);
    const sha = await git.head(root, branch);
    if (latest?.root === root && latest.sha === sha) return { ...latest, branch };
    const name = path.basename(root) || root;
    const signal = AbortSignal.any([closing.signal, AbortSignal.timeout(scanMs)]);
    // Git itself can't be told to stop, but nobody has to wait for it.
    const givenUp = Promise.withResolvers<never>();
    signal.addEventListener('abort', () => givenUp.reject(signal.reason), { once: true });
    try {
      const scan = await Promise.race([scanProject(committed, { root, sha, name, signal }), givenUp.promise]);
      return (latest = { root, branch, sha, name, scan });
    } catch (error) {
      if (closing.signal.aborted) throw new OrcError('unavailable', 'MINION is closing');
      if (!signal.aborted) throw error;
      throw new OrcError('unavailable', 'Reading this project took too long. Add it with the standard team, and change the team later', { reason: 'too_slow' } satisfies SlowScan);
    }
  };

  /** Of a project that was at this folder before, so that the owner learns what becomes of them. */
  const earlierRoles = (root: string): EarlierRole[] => {
    const earlier = store.read.projectByPath(root);
    // One that is still in the app can't be added again, so nothing becomes of its roles.
    if (!earlier || earlier.archivedAt === null) return [];
    const needed = rolesWithTasks(store.read, earlier.id);
    return store.read
      .roles(earlier.id)
      .filter(role => role.name !== LEAD_ROLE)
      .map(({ name, title }) => ({ name, title, hasTasks: needed.has(name) }));
  };

  /** By the scheduler's own rules, so that an account at its limit is none here either. */
  const choose = (only?: Id): { account: ProposalAccount } | { reason: string } => {
    const now = clock();
    const known = store.read.accountViews().filter(account => account.status !== 'signed_out' && (only === undefined || account.id === only));
    const [result] = schedule({
      ...store.read.schedulerInput(now, limits()),
      candidates: [
        {
          lane: 'lead', isOff: false, id: 'proposal', projectId: 'proposal', access: 'read', fullAccess: false, priority: 0, createdAt: now, notBefore: null, pausedReason: null,
          boundAccountId: null, holds: [], unmergedDeps: [],
          bindings: known.sort(byPreference).map(({ id }, rank) => ({ accountId: id, rank, model: null })),
        },
      ],
      projects: new Map([['proposal', { turnsLeft: 1, capResetsAt: null, workersRunning: 0 }]]),
      slots: { lead: { total: 1, inUse: 0, advisers: 0 }, worker: { total: 0, inUse: 0 } },
    });
    if (result?.kind === 'run') return { account: publicAccount(known.find(account => account.id === result.accountId)!) };
    if (known.length === 0) return { reason: only === undefined ? 'No account is signed in' : 'This account is not signed in any more' };
    return { reason: [...new Set(result?.reasons.map(({ text }) => text))].join('. ') };
  };

  /** One turn without tools in an empty folder. Resolves when the agent has ended. */
  const turn = async (accountId: Id, prompt: string, signal: AbortSignal): Promise<{ text: string } | { problem: ProposalProblem }> => {
    // Waiting for a check of this account takes a moment, and a lot can change in it.
    const account = store.read.account(accountId);
    if (signal.aborted || !account || account.removedAt !== null || account.status !== 'ready') {
      return { problem: { reason: 'no_account', text: 'The account is not signed in any more' } };
    }
    const cwd = scratchFolder(dataDir);
    mkdirSync(cwd, { recursive: true });
    const tooFar = new AbortController();
    let last = '';
    let length = 0;
    let usedTool = false;
    let done: DoneEvent | null = null;
    const events = providers[account.provider].run(
      {
        turnId: newId(),
        account: forProvider(account),
        cwd,
        prompt,
        instructions: PROPOSAL_INSTRUCTIONS,
        access: 'read',
        mcp: null,
        env: platform.minimalEnv(worktreeEnv),
        signal: AbortSignal.any([signal, tooFar.signal]),
      },
      async () => 'deny',
    );
    for await (const event of events) {
      if (event.type === 'done') done = event;
      else if (event.type === 'text') last = event.text;
      else if (event.type === 'text_delta') {
        length += event.text.length;
        if (length > MAX_ANSWER) tooFar.abort();
      } else if (event.type === 'tool') {
        // It has none, so whatever this is, somebody talked it into it.
        usedTool = true;
        tooFar.abort();
      } else if (event.type === 'quota') {
        const { windows } = event;
        store.tx(w => {
          const at = clock();
          w.saveQuota(accountId, windows.map(window => ({ ...window, observedAt: at, source: 'turn' })));
          emitQuota(w, accountId, at);
        });
      }
    }
    done ??= { type: 'done', outcome: 'error', kind: 'process', text: 'The agent stopped without a result' };
    const { outcome } = done;
    const said = redact(done.text).trim();
    if (outcome !== 'interrupted') {
      const end = done;
      store.tx(w => {
        const at = clock();
        if (w.account(accountId)?.removedAt !== null) return;
        applyToAccount(w, accountId, end, said.slice(0, MAX_REASON), at);
        emitAccount(w, accountId, at);
      });
    }
    if (tooFar.signal.aborted) return { problem: { reason: 'bad_answer', text: usedTool ? 'The agent tried to use a tool' : 'The answer was far too long' } };
    if (outcome === 'ok') return { text: said || redact(last) };
    return { problem: { reason: outcome === 'limit' ? 'limit' : 'failed', text: said.slice(0, MAX_REASON) || null } };
  };

  const ask = async (account: ProposalAccount, prompt: string, stopped: AbortSignal): Promise<ProposedRole[] | ProposalProblem> => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([stopped, timeout]);
    const ended = Promise.withResolvers<null>();
    signal.addEventListener('abort', () => ended.resolve(null), { once: true });
    if (signal.aborted) ended.resolve(null);
    // Nobody waits for a program that takes its time to end. Only `stop` does.
    const turning = accounts.hold(account.id, () => turn(account.id, prompt, signal));
    const over = turning.then(() => {}, () => {}).then(() => void turns.delete(over));
    turns.add(over);
    let result;
    try {
      result = await Promise.race([turning, ended.promise]);
    } catch (error) {
      log('error', 'The proposal of a team failed inside MINION', describeError(error));
      return { reason: 'failed', text: 'MINION could not go on. Its log has the details' };
    }
    if (result === null) return { reason: timeout.aborted && !stopped.aborted ? 'timeout' : 'stopped', text: null };
    if ('problem' in result) return result.problem;
    const team = readAnswer(result.text);
    return typeof team === 'string' ? { reason: 'bad_answer', text: team } : team;
  };

  /** `asked`: null when no agent is. A stop doesn't end the scan, because the team comes from it then. */
  const propose = async (folder: Folder, goal: string | undefined, asked: Question | null, problem: ProposalProblem | null = null): Promise<TeamProposal> => {
    const { name, scan } = await lookAt(folder);
    if (scan.size === 'empty' && !goal) throw new OrcError('invalid', 'No committed code was found. Say what you want to build');
    const fromScan = (why: ProposalProblem | null): TeamProposal => ({ source: 'scan', roles: teamFromScan(scan, goal), account: asked?.account ?? null, problem: why });
    if (!asked) return fromScan(problem);
    const { account, stopping } = asked;
    const answer = await ask(account, proposalPrompt(name, scan, goal), stopping.signal);
    if (Array.isArray(answer)) return { source: 'agent', roles: answer, account, problem: null };
    log('warn', 'An agent proposed no team', { accountId: account.id, reason: answer.reason });
    return fromScan(answer);
  };

  return {
    handlers: {
      scanFolder: async ({ body }) => {
        const { root, branch, scan } = await lookAt(body);
        const chosen = choose();
        return {
          scan,
          branch,
          earlierRoles: earlierRoles(root),
          account: 'account' in chosen ? chosen.account : null,
          noAccount: 'reason' in chosen ? chosen.reason : null,
          asking: current?.account ?? null,
        };
      },
      proposeTeam: async ({ body: { goal, accountId, ...folder } }) => {
        const wish = goal || undefined;
        if (accountId === null) return propose(folder, wish, null);
        if (current) throw new OrcError('busy', 'An agent is already asked for a team. Wait for it or stop it first', current.account);
        const chosen = choose(accountId);
        if ('reason' in chosen) return propose(folder, wish, null, { reason: 'no_account', text: chosen.reason });
        current = { account: chosen.account, stopping: new AbortController() };
        try {
          return await propose(folder, wish, current);
        } finally {
          current = null;
        }
      },
      stopTeamProposal: () => {
        current?.stopping.abort();
        return { ok: true };
      },
    },
    stop: async () => {
      closing.abort();
      current?.stopping.abort();
      await Promise.all(turns);
    },
  };
};
