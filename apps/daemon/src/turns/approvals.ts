import {
  agentRoleOf,
  isNeverNeeded,
  MAX_DANGEROUS_PER_TURN,
  mayUse,
  OrcError,
  shownMachineNames,
  type ApprovalAnswer,
  type ApprovalDetail,
  type ApprovalRecord,
  type ApprovalRequest,
  type ApprovalStatus,
  type Id,
  type LeadPart,
  type Ms,
  type RememberedCommand,
  type TurnAccess,
  type Writer,
} from '@orc/contracts';
import type { Core } from '../core.ts';
import { emitIn, need, needMainProject, needProject } from '../emit.ts';
import type { Handlers } from '../http/routes.ts';
import { describeError } from '../log.ts';
import { redact, redactDeep } from '../redact.ts';
import { cut } from '../tasks/text.ts';
import { ruleFor } from './commands.ts';
import { createLeadRequests, neverNeededText, ownerTime, refusedText, type LeadRequests } from './leadRequests.ts';

export interface AskingTurn {
  turnId: Id;
  taskId: Id | null;
  session: { id: Id; projectId: Id };
  access: TurnAccess;
  /** As in `TurnRequest`: the owner doesn't want to be asked about every command. */
  isAutoReviewed?: boolean;
  /** The working folder of the turn. */
  cwd: string;
  /** The helper it runs on. Left out: here. */
  machineId?: Id;
  /** Aborts when the turn is over or told to stop. */
  signal: AbortSignal;
  /** Ends the turn, because its agent tried too many dangerous things. */
  stop(reason: string): void;
}

interface Waiting {
  projectId: Id;
  /** From the request itself: in the stored one a secret is blacked out. Null when it can't be remembered. */
  rule: RememberedCommand | null;
  answer(answer: ApprovalAnswer): void;
}

const DECIDED = { allow_once: { status: 'allowed', note: 'It runs now, this once.' }, decline: { status: 'denied', note: 'Its worker reads your reason and goes on without it.' } } as const;

const MAX_SHOWN = 200;
const MAX_TITLE = 500;

const tooDangerous = (command: string): string => {
  // First without its secrets: a cut one would no longer be recognised.
  const text = redact(command).replace(/\s+/g, ' ').trim();
  return `It was stopped, because it tried ${MAX_DANGEROUS_PER_TURN} dangerous commands in one turn. None of them ran without your permission. The last one: ${text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN - 1)}…` : text}`;
};

const isSame = (a: RememberedCommand, b: RememberedCommand): boolean => a.shell === b.shell && a.folder === b.folder && a.command === b.command;

export interface Approvals {
  /** Never rejects, see `Approve`. */
  request(turn: AskingTurn, request: ApprovalRequest): Promise<ApprovalAnswer>;
  /** Inside the transaction that ends the turn: a request without its turn can't be answered any more. */
  expireTurn(w: Writer, turnId: Id, at: Ms): void;
  /** The Manager of this project answers a request of one of its workers. Call `after` once that is stored. */
  decideAsLead(w: Writer, projectId: Id, id: Id, answer: { decision: 'allow_once' | 'decline' | 'pass_to_owner'; reason: string }, at: Ms): { result: Record<string, unknown>; after?: () => void };
  unreadByLead: LeadRequests['unread'];
  /** Ends what a worker has waited for long enough. Returns what stops it. */
  watch(): () => void;
  handlers: Handlers;
}

export interface ApprovalsDeps {
  /** What the agent has changed in this folder and not handed in yet. */
  changedFiles(cwd: string): Promise<string[]>;
}

/** Carries permission requests from a running turn to the owner or the Manager, and the answer back. */
export const createApprovals = (core: Core, { changedFiles }: ApprovalsDeps = { changedFiles: async () => [] }): Approvals => {
  const { store, clock, newId, log } = core;
  const leads = createLeadRequests(core);
  const waiting = new Map<Id, Waiting>();
  /** Dangerous requests of a running turn that the owner hasn't allowed. */
  const dangerous = new Map<Id, Set<Id>>();

  /** False when somebody decided earlier. The first decision stands. */
  const resolve = (w: Writer, id: Id, status: Exclude<ApprovalStatus, 'pending'>, at: Ms, how: Partial<Pick<ApprovalRecord, 'lead' | 'unanswered'>> = {}): boolean => {
    if (!w.resolveApproval(id, status, at, how)) return false;
    const approval = need(w.approval(id), 'approval');
    const { turnId, projectId } = approval;
    if (approval.lead) leads.settled(w, approval, at);
    const session = turnId === null ? null : w.session(need(w.turn(turnId), 'turn').sessionId);
    w.emit({ type: 'approval.resolved', payload: { approvalId: id, status, ...how }, projectId, sessionId: session?.id ?? null, at });
    return true;
  };

  const expire = (id: Id): void => {
    try {
      store.tx(w => void resolve(w, id, 'expired', clock()));
    } catch (error) {
      log('error', 'Could not end a permission request', describeError(error));
    }
  };

  /** First of all where: what the owner allows happens on another computer than the one they may think of. */
  const titleOf = (title: string, machineId: Id | undefined): string => {
    const text = redact(title);
    if (machineId === undefined) return text;
    const all = store.read.machines().toSorted((a, b) => a.pairedAt - b.pairedAt);
    return cut(`On ${shownMachineNames(all).get(machineId) ?? 'another computer'}: ${text}`, MAX_TITLE);
  };

  /** Open requests in the project that the rule would have allowed. */
  const sameAs = (projectId: Id, rule: RememberedCommand): Id[] =>
    [...waiting].filter(([, other]) => other.projectId === projectId && other.rule !== null && isSame(other.rule, rule)).map(([id]) => id);

  return {
    request: async (turn, { title, detail, signal }) => {
      const over = AbortSignal.any([turn.signal, signal]);
      if (over.aborted) return 'deny';
      const id = newId();
      const { projectId } = turn.session;
      // It stands in for an owner who is away, so there is nobody to ask. What is harmless runs without this.
      if (turn.taskId === null && agentRoleOf(need(store.read.session(turn.session.id), 'session')) === 'reviewer') return { refused: 'You only read here, and nobody can allow more. Judge the change from its diff and the files' };
      // A rule was made for this computer. Which command it is that runs on the other one is only that one's word.
      const rule = turn.machineId === undefined ? ruleFor(turn, detail) : null;
      if (turn.taskId !== null && detail.kind === 'command' && detail.danger && isNeverNeeded(detail.danger)) return { refused: neverNeededText(detail.danger) };
      const isDangerous = detail.kind === 'command' && detail.danger?.isCertain === true;
      if (isDangerous) {
        const tried = dangerous.get(turn.turnId) ?? new Set();
        dangerous.set(turn.turnId, tried.add(id));
        if (tried.size >= MAX_DANGEROUS_PER_TURN) {
          turn.stop(tooDangerous(detail.command));
          return 'deny';
        }
      }
      try {
        // Read each time, so that a deleted rule no longer counts.
        if (rule && store.read.isCommandAllowed(projectId, rule)) return 'allow';
        const shown: ApprovalDetail = detail.kind === 'command' ? { ...detail, canRemember: rule !== null } : detail;
        // Its folder on another computer can't be looked into from here.
        const isForLead = turn.machineId === undefined && leads.partFor(store.read, turn, detail) !== undefined;
        const files = isForLead ? await changedFiles(turn.cwd).catch(() => null) : null;
        if (over.aborted) return 'deny';
        const at = clock();
        store.tx(w => {
          const lead = leads.partFor(w, turn, detail);
          w.createApproval({
            id,
            projectId,
            turnId: turn.turnId,
            taskId: turn.taskId,
            title: titleOf(title, turn.machineId),
            ...(turn.machineId !== undefined && { machineId: turn.machineId }),
            // The owner sees what will really run, except for a secret in it.
            detail: redactDeep(shown),
            createdAt: at,
            ...(lead ? { lead } : ownerTime(turn.taskId, at)),
          });
          const approval = need(w.approval(id), 'approval');
          emitIn(w, turn.session, at, 'approval.created', { approval });
          leads.created(w, turn, approval, files, at);
        });
      } catch (error) {
        log('error', 'Could not handle a permission request, so it was denied', describeError(error));
        return 'deny';
      }
      const answer = await new Promise<ApprovalAnswer>(done => {
        waiting.set(id, { projectId, rule, answer: done });
        over.addEventListener('abort', () => done('deny'), { once: true });
      });
      waiting.delete(id);
      if (over.aborted) expire(id);
      if (answer === 'allow') dangerous.get(turn.turnId)?.delete(id);
      return answer;
    },
    expireTurn: (w, turnId, at) => {
      dangerous.delete(turnId);
      for (const { id } of w.pendingApprovals({ turnId })) resolve(w, id, 'expired', at);
    },
    decideAsLead: (w, projectId, id, { decision, reason }, at) => {
      const approval = leads.needDecidable(w, projectId, id);
      if (decision === 'pass_to_owner') {
        leads.leave(w, approval, { did: 'passed_on', reason }, at);
        return { result: { requestId: id, note: 'The owner decides now. Without an answer in 5 minutes it is declined.' } };
      }
      const asked = waiting.get(id);
      const { status, note } = DECIDED[decision];
      if (!asked || !resolve(w, id, status, at, { lead: { did: status, reason } })) throw new OrcError('conflict', 'Its worker no longer waits for this');
      return { result: { requestId: id, note }, after: () => asked.answer(decision === 'allow_once' ? 'allow' : { refused: refusedText(reason) }) };
    },
    unreadByLead: leads.unread,
    watch: () =>
      leads.watch((w, { id }, text, at) => {
        const asked = waiting.get(id);
        if (!resolve(w, id, asked ? 'denied' : 'expired', at, asked ? { unanswered: true } : {})) return () => {};
        return () => asked?.answer({ refused: text });
      }),
    handlers: {
      decideApproval: ({ params: { id }, body: { decision, remember } }, visitor) => {
        if (remember && !mayUse('local', visitor.device, visitor.arrivedAt)) throw new OrcError('forbidden', 'Only on the computer can you allow a command for good');
        const approval = need(store.read.approval(id), 'approval');
        if (approval.detail.kind === 'merge') throw new OrcError('internal', 'A merge is decided by the review of its task');
        const asked = waiting.get(id);
        const rule = remember ? asked?.rule : null;
        if (remember && asked && !rule) throw new OrcError('rule_broken', 'This request has to be decided each time');
        const decided = store.tx(w => {
          const at = clock();
          if (!resolve(w, id, !asked ? 'expired' : decision === 'allow' ? 'allowed' : 'denied', at) || !asked) return [];
          if (!rule) return [id];
          w.addCommandRule({ id: newId(), projectId: asked.projectId, ...rule, createdAt: at });
          return [id, ...sameAs(asked.projectId, rule).filter(other => resolve(w, other, 'allowed', at))];
        });
        if (decided.length === 0) throw new OrcError('expired', 'This request can no longer be answered');
        for (const each of decided) waiting.get(each)?.answer(decision);
        return { ok: true };
      },
      listCommandRules: ({ params: { id } }) => {
        needProject(store.read, id);
        return { rules: store.read.commandRules(id) };
      },
      deleteCommandRule: ({ params: { id } }) => {
        needMainProject(store.read, need(store.read.commandRule(id), 'command rule').projectId);
        store.tx(w => w.deleteCommandRule(id));
        return { ok: true };
      },
    },
  };
};
