import {
  MAX_DANGEROUS_PER_TURN,
  mayUse,
  OrcError,
  type ApprovalDetail,
  type ApprovalRequest,
  type ApprovalStatus,
  type Id,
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
import { ruleFor } from './commands.ts';

type Answer = 'allow' | 'deny';

export interface AskingTurn {
  turnId: Id;
  taskId: Id | null;
  session: { id: Id; projectId: Id };
  access: TurnAccess;
  /** The working folder of the turn. */
  cwd: string;
  /** Aborts when the turn is over or told to stop. */
  signal: AbortSignal;
  /** Ends the turn, because its agent tried too many dangerous things. */
  stop(reason: string): void;
}

interface Waiting {
  projectId: Id;
  /** From the request itself: in the stored one a secret is blacked out. Null when it can't be remembered. */
  rule: RememberedCommand | null;
  answer(answer: Answer): void;
}

const MAX_SHOWN = 200;

const tooDangerous = (command: string): string => {
  // First without its secrets: a cut one would no longer be recognised.
  const text = redact(command).replace(/\s+/g, ' ').trim();
  return `It was stopped, because it tried ${MAX_DANGEROUS_PER_TURN} dangerous commands in one turn. None of them ran without your permission. The last one: ${text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN - 1)}…` : text}`;
};

const isSame = (a: RememberedCommand, b: RememberedCommand): boolean => a.shell === b.shell && a.folder === b.folder && a.command === b.command;

export interface Approvals {
  /** Never rejects, see `Approve`. */
  request(turn: AskingTurn, request: ApprovalRequest): Promise<Answer>;
  /** Inside the transaction that ends the turn: a request without its turn can't be answered any more. */
  expireTurn(w: Writer, turnId: Id, at: Ms): void;
  handlers: Handlers;
}

/** Carries permission requests from a running turn to the owner and the answer back. */
export const createApprovals = ({ store, clock, newId, log }: Core): Approvals => {
  const waiting = new Map<Id, Waiting>();
  /** Dangerous requests of a running turn that the owner hasn't allowed. */
  const dangerous = new Map<Id, Set<Id>>();

  /** False when somebody decided earlier. The first decision stands. */
  const resolve = (w: Writer, id: Id, status: Exclude<ApprovalStatus, 'pending'>, at: Ms): boolean => {
    if (!w.resolveApproval(id, status, at)) return false;
    const { turnId, projectId } = need(w.approval(id), 'approval');
    const session = turnId === null ? null : w.session(need(w.turn(turnId), 'turn').sessionId);
    w.emit({ type: 'approval.resolved', payload: { approvalId: id, status }, projectId, sessionId: session?.id ?? null, at });
    return true;
  };

  const expire = (id: Id): void => {
    try {
      store.tx(w => void resolve(w, id, 'expired', clock()));
    } catch (error) {
      log('error', 'Could not end a permission request', describeError(error));
    }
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
      const rule = ruleFor(turn, detail);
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
        const at = clock();
        store.tx(w => {
          w.createApproval({
            id,
            projectId,
            turnId: turn.turnId,
            taskId: turn.taskId,
            title: redact(title),
            // The owner sees what will really run, except for a secret in it.
            detail: redactDeep(shown),
            createdAt: at,
          });
          emitIn(w, turn.session, at, 'approval.created', { approval: need(w.approval(id), 'approval') });
        });
      } catch (error) {
        log('error', 'Could not handle a permission request, so it was denied', describeError(error));
        return 'deny';
      }
      const answer = await new Promise<Answer>(done => {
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
    handlers: {
      decideApproval: ({ params: { id }, body: { decision, remember } }, visitor) => {
        if (remember && !mayUse('local', visitor.device, visitor.arrivedAt)) throw new OrcError('forbidden', 'Only on the PC can you allow a command for good');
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
