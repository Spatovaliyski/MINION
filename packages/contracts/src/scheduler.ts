import { z } from 'zod';
import type { HoldKind, Ms, RoleAccess, TaskKind, TaskState } from './common.ts';
import { idSchema, msSchema, type Id } from './common.ts';
import type { Offer, ProjectPlace } from './link.ts';
import type { QuotaReading } from './quota.ts';

export const waitCodeSchema = z.enum([
  'held',
  /** Parked until somebody takes it out, see `TaskRecord.backlog`. */
  'backlog',
  'dependency',
  /** A dependency was cancelled, so this never resolves by itself. */
  'dependency_cancelled',
  'slots',
  'backoff',
  /** Collecting messages for a moment, so that they cost one lead turn. */
  'batching',
  'turn_cap',
  'lead_paused',
  'account_disabled',
  /** The same start failure again and again on this account and model. The owner lifts it. */
  'start_failures',
  'signed_out',
  'limit',
  'quota',
  /** An API-key account has used its monthly budget. */
  'budget',
  'account_busy',
  'sandbox',
  'no_binding',
  /** The owner has switched the role off. */
  'role_off',
  'resources',
  /** Another merge or another exclusive gate comes first. */
  'queue',
  /** It has to go on, or be checked, on a helper that isn't there now. */
  'machine_offline',
  /** No account of the role is signed in on the helper. */
  'machine_account',
  /** Its helper is gone for good, and its commits are not approved. It waits for a helper that may go on with them, or for `continueHere`. */
  'machine_lost',
  /** Nothing can take it now where it was chosen to run. Another choice ends this, see `TaskView.runsOn`. */
  'machine_choice',
  /** The project is moving to another main. */
  'handover',
  /** Two computers claim to be the main. The owner chooses. */
  'main_conflict',
]);
export type WaitCode = z.infer<typeof waitCodeSchema>;

export const waitReasonSchema = z.object({
  code: waitCodeSchema,
  /** Ready to show, for example "Codex Work at 97%, resets 01:22". */
  text: z.string(),
  /** When this reason ends. Belongs to this reason only. Null when nobody knows. */
  until: msSchema.nullable(),
  accountId: idSchema.optional(),
  holdId: idSchema.optional(),
  machineId: idSchema.optional(),
  taskIds: z.array(idSchema).optional(),
});
export type WaitReason = z.infer<typeof waitReasonSchema>;

export interface AccountState {
  /** For the text of a wait reason. */
  alias: string;
  enabled: boolean;
  signedIn: boolean;
  /** False when a write turn would silently run read-only. */
  canWrite: boolean;
  /**
   * Running worker turns, plus tasks that were dispatched to this account and have no turn yet
   * because their worktree is still being prepared. Turns without a task count for neither number:
   * with them, two workers could keep a lead on the same account waiting although its slot is free.
   */
  running: number;
  maxParallel: number;
  /** Start failures that repeated. `model` null stands for the provider's own choice. */
  blocked: { model: string | null; reason: string }[];
  readings: QuotaReading[];
  /** When a used-up monthly budget starts again: the first of next month, UTC. Null while there is budget or none is set. */
  budgetBlockedUntil: Ms | null;
  limitedUntil: Ms | null;
}

/** A helper that is connected and runs the same version. What it reports counts only for work on it. */
export interface HelperState {
  /** For the text of a wait reason. */
  name: string;
  /** What it lends this computer, with the slots that are free. */
  offer: Offer;
  /**
   * By the id of the account here with the same sign-in. `readings`, `limitedUntil` and the budget are the worse of both. `running`
   * counts the turns on all computers, because `maxParallel` is for the account as a whole.
   */
  accounts: ReadonlyMap<Id, AccountState>;
}

/** Why a linked computer can't get any task now. checks, off: what it lends. */
export type AwayReason = 'offline' | 'version' | 'checks' | 'off';

/** A project has one conversation per role, so its id has to name both. No id contains a slash. */
export const roleChatId = (projectId: Id, role: string): Id => `${projectId}/${role}`;
export const roleChatOf = (id: Id): { projectId: Id; role: string } => {
  const at = id.lastIndexOf('/');
  return { projectId: id.slice(0, at), role: id.slice(at + 1) };
};

export interface Candidate {
  /** role: the conversation with a role that isn't the lead. direct: the one with the agent that works without the team. */
  lane: 'lead' | 'role' | 'direct' | 'worker';
  /** The task, the project for the lead lane, or `roleChatId`. */
  id: Id;
  projectId: Id;
  access: RoleAccess;
  /** The project's approval mode is `full`. Without a sandbox to rely on, `canWrite` doesn't matter. */
  fullAccess: boolean;
  priority: number;
  createdAt: Ms;
  notBefore: { at: Ms; why: 'backoff' | 'batching' } | null;
  /** Set when the lead or this conversation was paused. Always null for tasks, which use holds. */
  pausedReason: string | null;
  /** The owner has switched its role off. */
  isOff: boolean;
  /**
   * The account of the open session. Leaving it means losing the conversation. Null without an
   * open session, and when that account was removed.
   */
  boundAccountId: Id | null;
  /**
   * `rank`: 0 is preferred. The accounts that have the model chosen for the task come first, then the
   * role's own order counts.
   * `model` as `modelFor` gives it, never AUTO_MODEL. Decides which quota windows and which start
   * failures of that account count, see `windowCovers`.
   */
  bindings: { accountId: Id; rank: number; model: string | null }[];
  /** Active ones for this task plus project-wide ones. Project-wide holds never stop the lead. */
  holds: { id: Id; kind: HoldKind; reason: string; expiresAt: Ms | null }[];
  unmergedDeps: { id: Id; title: string; state: TaskState; backlog?: boolean }[];
  /** See `TaskRecord.backlog`. Left out: it isn't. */
  backlog?: boolean;
  /** Of a task. Left out: nothing of it can go to a helper. */
  kind?: TaskKind;
  /** The role of a task, which a helper may lend for or not. */
  role?: string;
  /** How people know that role, for the text of a wait reason. */
  roleTitle?: string;
  /** The choice for this task alone: THIS_COMPUTER or a helper. It counts before that of its project. Left out: as the project. */
  runsOn?: Id;
  /** The helper that has its folder and conversation. It runs there or waits. Left out: it has none. */
  machineId?: Id;
  /**
   * The helpers whose commits it has, while nobody has approved them. Then it never runs here, and on another helper
   * only with `Offer.foreign`. Left out: none, or the owner chose `continueHere`.
   */
  makers?: readonly Id[];
}

export interface SchedulerInput {
  /** Every ready task, and everyone without a task who has something to read and isn't running. */
  candidates: Candidate[];
  accounts: ReadonlyMap<Id, AccountState>;
  /**
   * `workersRunning`: worker slots this project uses. A free slot goes to the project that uses
   * the fewest, then to the one whose next task has waited longer. Priorities only decide which
   * task of a project is the next one; they never compare projects.
   */
  projects: ReadonlyMap<
    Id,
    {
      turnsLeft: number;
      capResetsAt: Ms | null;
      workersRunning: number;
      /** The helpers it is shared with. Left out: none. */
      helpers?: readonly Id[];
      /** Left out: auto. */
      runsOn?: ProjectPlace;
      /** `handover` or `main_conflict`: nothing of it starts, its Manager included. */
      block?: WaitReason | null;
    }
  >;
  /**
   * Separate lanes, so workers can never take the lead's slot. Every `running` task uses a worker
   * slot, also before its turn starts, and so does every running gate.
   * `lead.inUse` counts every turn without a task. `advisers`: how many of those belong to other
   * roles than the lead. They borrow the leads' slots, see `adviserSlots`. The agent that works without
   * a team stands for the lead there, so it is none of them.
   */
  slots: { lead: { total: number; inUse: number; advisers: number }; worker: { total: number; inUse: number } };
  /** Helpers that can take work now. Left out: none, so everything runs here. */
  machines?: ReadonlyMap<Id, HelperState>;
  /** The other linked computers, for the texts. Left out: none. */
  away?: ReadonlyMap<Id, { name: string; why: AwayReason }>;
  /** Low disk or memory. Stops new turns, never running ones. */
  resourceBlock: WaitReason | null;
  sessionAffinityMs: Ms;
  now: Ms;
}

/** Not called Pick, which would hide TypeScript's own type. */
export type ScheduleResult =
  | { kind: 'run'; lane: Candidate['lane']; id: Id; accountId: Id; /** The helper that runs it. Left out: this computer. */ machineId?: Id }
  /** `until` is the earliest moment worth looking again; null means only an event can change it. */
  | { kind: 'wait'; lane: Candidate['lane']; id: Id; reasons: WaitReason[]; until: Ms | null };

/** Pure. Returns exactly one result per candidate, with at least one reason for each wait. */
export type Schedule = (input: SchedulerInput) => ScheduleResult[];
