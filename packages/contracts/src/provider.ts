import type { TurnActivity } from './activity.ts';
import type { AuthKind, ContextUse, ErrorKind, Id, Ms, ProviderId, SandboxState, TokenUse } from './common.ts';
import type { TurnApprovalDetail } from './approval.ts';
import type { CheckCommand, IsHarmless } from './danger.ts';
import type { ModelInfo, ReportedSetup } from './models.ts';
import type { PictureType } from './pictures.ts';
import type { Platform, ProgramInfo } from './platform.ts';
import type { QuotaWindow } from './quota.ts';
import type { TodoStep } from './todo.ts';

export interface ProviderAccount {
  id: Id;
  provider: ProviderId;
  auth: AuthKind;
  /** CLAUDE_CONFIG_DIR or CODEX_HOME. Only the provider's own program opens the login files in it. */
  homeDir: string;
}

/**
 * read: may not change files. write: may change files inside `cwd`; everything else asks.
 * full: a write role in a project with the approval mode `full`. No sandbox, and no questions
 * but for a command in which `checkCommand` finds something.
 */
export type TurnAccess = 'read' | 'write' | 'full';

export interface TurnImage {
  type: PictureType;
  /** The file, in base64. */
  data: string;
}

export interface TurnRequest {
  turnId: Id;
  account: ProviderAccount;
  /** The task worktree, or the project folder for the lead. */
  cwd: string;
  /** Anything that changes per turn goes here: `instructions` may be fixed when a session starts. */
  prompt: string;
  /** Pictures that the prompt speaks of, in the order in which it numbers them. Left out: none. */
  images?: TurnImage[];
  instructions: string;
  /** The `ref` of an earlier `session` event. */
  resumeRef?: string;
  model?: string;
  /** Left out: as the provider usually does, also for a resumed session. */
  effort?: string;
  access: TurnAccess;
  /**
   * Only with `write`: the provider's own safety check answers in place of the owner. It limits nothing less
   * than before, and what it leaves open still asks. Left out: no.
   */
  isAutoReviewed?: boolean;
  /**
   * The owner works with this agent directly, in the project's own folder. There it may also look things up
   * on the web and commit, where the provider's program can do that. Left out: no.
   */
  isDirect?: boolean;
  /** Gives the agent the provider's own tool for a to-do list, which can do nothing else. Left out: no. */
  hasTodo?: boolean;
  /**
   * The work is for another computer. Its agent may read only its own folder and what it printed itself: what else is here
   * belongs to this computer or to a third one. As far as the provider's program can limit that. Left out: no.
   */
  isLent?: boolean;
  /** Of `isLent`: the repository that `cwd` is a worktree of. The agent's commands may read it too, because Git needs it. */
  repoDir?: string;
  /**
   * Valid for this turn only. Must not appear on a command line, in an event or in a log.
   * Null: a turn without any tool, not even for reading. The agent only answers its prompt.
   */
  mcp: { url: string; token: string } | null;
  /** Already minimal. The adapter adds its own variables and never merges in process.env. */
  env: Record<string, string>;
  signal: AbortSignal;
  /** Called once the agent can be told something while it works. Left out by who never does that, and never called where it can't be done. */
  onOpen?: (passOn: PassOn) => void;
}

/**
 * What became of a message that was passed on during a turn. `read`: the agent has it. `refused`: it surely never gets it,
 * such as when the turn was about to end. `unknown`: nobody can say, so it must not be passed on a second time.
 */
export type Passed = 'read' | 'refused' | 'unknown';
/** The agent reads it after its current step. Never rejects, and never ends the turn. */
export type PassOn = (message: { text: string; images?: TurnImage[] }) => Promise<Passed>;

export type DoneEvent = {
  type: 'done';
  /** The final answer, or a readable reason when there is none. */
  text: string;
  /**
   * Total for the provider session so far, resumed turns included, as providers report it.
   * The daemon stores the difference from the last total as the turn's cost.
   */
  sessionCostUsd?: number;
  /**
   * Of this one turn, over all its requests to the model. Never a running total: an adapter whose
   * provider only gives one takes off what it was before the turn. Left out when that isn't known,
   * because a wrong number is worse than none. Claude leaves out calls on the side, such as summing up
   * a full context. Has to match `tokenUseSchema`.
   */
  usage?: TokenUse;
  /**
   * The conversation after its last request to the model. Left out when the provider did not say how
   * large it is: never worked out from `usage`, which adds up the requests. Null: the size from before
   * no longer holds, because the history was summed up and nothing said to how much. `parts` only as the
   * provider reported them, never estimated here. Asking for them costs no tokens and can't fail the turn.
   */
  context?: (Omit<ContextUse, 'at' | 'compactedAt'> & { used: number }) | null;
  /** When the history was last summed up during this turn. */
  compactedAt?: Ms;
} & (
  | { outcome: 'ok' }
  /** `model`: the limit is only for this model family, as in `QuotaWindow`. The account can go on with others. */
  | { outcome: 'limit'; resetsAt: Ms | null; model: string | null }
  | { outcome: 'error'; kind: ErrorKind; retryAfterMs?: number }
  | { outcome: 'interrupted' }
);

/**
 * A picture that the agent has looked at. `data`: the file as the agent got it, in base64. `path`: where it lies,
 * from a provider that only names it. The daemon checks both before it shows anything.
 */
export type SeenPicture = { data: string } | { path: string };

export type AgentEvent =
  /** Sent once the provider can really resume it. */
  | { type: 'session'; ref: string }
  /**
   * What the provider really uses, as far as it says so. Again when that changes, and `effort` only where it is
   * certain. Never what was merely asked for.
   */
  | ({ type: 'using' } & ReportedSetup)
  /** Live text. `block` is any string that is unique within the turn. */
  | { type: 'text_delta'; block: string; text: string }
  /**
   * The complete text of a block, sent once per block, also when deltas came before.
   * It replaces them, so it is the only text that has to be right.
   */
  | { type: 'text'; block: string; text: string }
  /**
   * `picture` and `skills` (their names) only with an `end` that went well, and only as the provider reported them.
   * `output`, also only with an `end`: what a command printed, or why a tool failed.
   */
  | { type: 'tool'; callId: string; name: string; summary: string; phase: 'start' | 'end'; ok?: boolean; picture?: SeenPicture; skills?: string[]; output?: string }
  /** A piece of what a running command prints, from a provider that says so. The `output` of its end has all of it. */
  | { type: 'output'; callId: string; text: string }
  /** Sent when it changes. Text or a tool ends it. */
  | { type: 'activity'; activity: TurnActivity }
  /**
   * The agent's own to-do list, always whole, as its provider reports it. No steps: it has emptied it. `usage`: of this turn so far,
   * as in `done`, with the list sent again when it has changed. Without a list nobody needs that, so then it isn't sent.
   */
  | { type: 'todo'; steps: TodoStep[]; usage?: TokenUse }
  /**
   * Only windows that were reported, with sparse updates already merged by the adapter.
   * Windows that are left out keep their last reading.
   */
  | { type: 'quota'; windows: QuotaWindow[] }
  /** The provider said something that means nothing to us, such as thinking. Only proves that the turn is alive. At most one per second. */
  | { type: 'alive' }
  | DoneEvent;

export interface ApprovalRequest {
  turnId: Id;
  title: string;
  detail: TurnApprovalDetail;
  /** Aborts when the provider no longer waits for the answer. */
  signal: AbortSignal;
}
/** `deny`: the owner said no, or nobody can answer any more. `refused`: the Manager said no or nobody answered in time, and this tells the agent so. */
export type ApprovalAnswer = 'allow' | 'deny' | { refused: string };
/** Never rejects. Ends as `deny` when the turn ends or the signal aborts. */
export type Approve = (request: ApprovalRequest) => Promise<ApprovalAnswer>;

/** `terminal` opens a normal terminal window, for when the browser can't report back. */
export type SignInMethod = 'browser' | 'terminal';

export interface SignIn {
  /** Set when the app has to open the page itself. Short-lived: never store or log it. */
  url: string | null;
  /** Resolves false on failure or cancel. Never rejects. */
  finished: Promise<boolean>;
  cancel(): void;
}

export interface Identity {
  /** Shown on the account card and used to spot duplicates, usually the email plus workspace. */
  label: string;
  plan: string | null;
  expiresAt: Ms | null;
}

/**
 * The only place where a provider is known. No provider type leaves an adapter.
 *
 * Checks of one account never overlap: two programs that renew the same login at once can sign it
 * out. The adapter queues `whoAmI`, `readQuota`, `listModels`, `sandbox` and the sign-in calls per
 * account, and the caller asks for none of them while a turn runs on it, except for `listModels`: an
 * adapter that can't answer that beside a turn throws `busy` and starts nothing.
 * Connectors of the owner's Claude or ChatGPT login are always off: they could get round the gates.
 */
export interface ProviderAdapter {
  readonly provider: ProviderId;

  /** Subscriptions only. The caller makes sure there is one sign-in at a time per provider. */
  startSignIn(account: ProviderAccount, method: SignInMethod): Promise<SignIn>;
  /** API-key accounts only. The key is kept in the account's folder and nowhere else. */
  signInWithKey(account: ProviderAccount, apiKey: string): Promise<void>;
  signOut(account: ProviderAccount): Promise<void>;
  /** Null means signed out. Throws when it can't tell, so a hiccup never looks like a lost login. */
  whoAmI(account: ProviderAccount): Promise<Identity | null>;

  /**
   * `ready` only after a real command has run inside the sandbox and a write outside it was
   * refused, once per account and program version. A provider that can't tell says `needs_setup`.
   */
  sandbox(account: ProviderAccount): Promise<SandboxCheck>;
  /** `elevated` may ask for administrator approval, so call it only after the owner chose it. */
  setUpSandbox(account: ProviderAccount, mode: SandboxMode): Promise<SandboxCheck>;

  /**
   * Exactly one `done`, always last. Never throws. An abort, also one from before the start,
   * ends as `interrupted`, and by then nothing the turn started is still running.
   * A `write` turn that would silently become read-only ends as error kind `sandbox`.
   */
  run(request: TurnRequest, approve: Approve): AsyncIterable<AgentEvent>;
  /** Every window the provider reports; `usedPct` null where it didn't say. Throws when it can't ask. */
  readQuota(account: ProviderAccount): Promise<QuotaWindow[]>;

  /**
   * The models this account can choose, best first, without hidden ones and without an entry that
   * only stands for the default. Each with its levels of effort, named as the provider names them: the page has no
   * names of its own. Sends no prompt, so it uses no quota. Throws when it can't ask.
   */
  listModels(account: ProviderAccount): Promise<ModelInfo[]>;

  /** Ends the processes kept for one account, or for all. Turns still running end as `interrupted`. */
  dispose(accountId?: Id): Promise<void>;
}

export type SandboxMode = 'elevated' | 'unelevated';

export interface SandboxCheck {
  state: SandboxState;
  /** Why it isn't ready, readable. */
  note: string | null;
}

/** `data` must already be free of tokens, prompts and login output. */
export type Log = (level: 'info' | 'warn' | 'error', message: string, data?: Record<string, unknown>) => void;

export interface ProviderDeps {
  platform: Platform;
  /** Looked up on each use, because a program can move or update while the daemon runs. Throws `unavailable`. */
  program(): Promise<ProgramInfo>;
  /** An empty folder owned by the app, for checks that need a working directory but no project. */
  scratchDir: string;
  /**
   * To be asked about every command before it runs, in every mode, as far as the provider's program says it
   * beforehand. What it finds goes to `approve` as `danger`. When it throws, the command is refused.
   */
  checkCommand: CheckCommand;
  /** To be asked before somebody is bothered with a command in which that found nothing. True: it may run. */
  isHarmless: IsHarmless;
  log: Log;
}
export type CreateProvider = (deps: ProviderDeps) => ProviderAdapter;

/**
 * The folder in `scratchDir` for the temporary files of everything that runs for one account. The
 * adapter makes it, the daemon cleans it. The one of Claude is short, because Claude Code adds the
 * whole path of the working folder below it, and Windows programs give up at 260 characters.
 */
export const agentTempName = ({ provider, id }: Pick<ProviderAccount, 'provider' | 'id'>): string =>
  provider === 'claude' ? `t-${id.replace(/[^a-z0-9]/gi, '').slice(0, 12)}` : `codex-temp-${id}`;
/** Also true for one whose account is gone. */
export const isAgentTemp = (name: string): boolean => /^(t|codex-temp)-/.test(name);
