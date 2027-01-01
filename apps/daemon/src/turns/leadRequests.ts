import { clip } from '@orc/core';
import { DANGER_REASONS, isWithLead, DECIDES_MS, LEAD_ROLE, MAX_LEAD_COMMAND, OrcError, REQUEST_KEY, type ApprovalDetail, type ApprovalRecord, type DangerWhy, type EventType, type Id, type LeadPart, type Ms, type Reader, type TaskRecord, type TurnAccess, type TurnApprovalDetail, type WaitReason, type Writer } from '@orc/contracts';
import type { Core } from '../core.ts';
import { emitIn, need, startsHere } from '../emit.ts';
import { describeError } from '../log.ts';
import { titled } from '../merging/texts.ts';
import { post } from '../tasks/post.ts';
import { isOwnersTask, withdrawFromLead } from '../tasks/steps.ts';
import { quoted } from '../tasks/text.ts';

type CommandDetail = Extract<ApprovalDetail, { kind: 'command' }>;

/** Waits that end by themselves in a moment. With any other the Manager can't work. */
const MOMENTARY: ReadonlySet<WaitReason['code']> = new Set<WaitReason['code']>(['batching', 'slots', 'backoff']);
/** What brings a request with a time limit, or takes one away from the Manager. A turn of it that has ended may have read one and said nothing. */
const RELEVANT: ReadonlySet<EventType> = new Set<EventType>(['approval.created', 'turn.ended', 'lead.wait', 'lead.paused', 'project.updated', 'project.removed', 'roles.updated']);
/** After a failure, such as a database that was locked. */
const RETRY_MS = 5000;
/** Of a command that the Manager is only told about. */
const MAX_TOLD = 500;

export const requestKey = (approvalId: Id): string => `${REQUEST_KEY}${approvalId}`;

/** Also after it went to the owner for want of an answer: the first answer counts, and the owner may be away. */
export const canLeadAnswer = (approval: ApprovalRecord | null): boolean =>
  approval !== null && approval.status === 'pending' && (approval.lead?.did === 'asked' || approval.lead?.did === 'no_answer');

/** The reasons are written for the agent that gave the command. */
const reasonOf = (why: DangerWhy): string => DANGER_REASONS[why].replace(/\byour\b/g, 'its').replace(/\byou\b/g, 'it');

/** Whether the Manager is at work at all, as far as the app knows. */
const isAble = (read: Reader, projectId: Id): boolean => {
  const project = read.project(projectId);
  const role = read.role(projectId, LEAD_ROLE);
  return project !== null && startsHere(read, projectId) && project.leadPausedReason === null && project.leadWait.every(({ code }) => MOMENTARY.has(code)) && role !== null && role.active && role.bindings.length > 0;
};

// An agent wrote the command, the title and even the folder, so each is quoted once more inside the message of the app.

/** `isElsewhere`: then the folder says nothing here, and other computers may come to read this. */
const askText = (task: TaskRecord, id: Id, { command, cwd, danger }: CommandDetail, isElsewhere: boolean): string =>
  [
    `Task ${task.id} (${task.role}) stands still and waits for you: its agent wants to run a command that the check could not clear, because ${reasonOf(danger!.why)}. ${titled(task)}`,
    ...(isElsewhere ? ['It works on another computer, and the command would run there.'] : []),
    ...(cwd === null || isElsewhere ? [] : [`In the folder:\n${quoted(cwd)}`]),
    `The command:\n${quoted(command)}`,
    // The check shows a part that it can't read as "…", which alone says nothing.
    ...(danger!.target === null || danger!.target === '…' ? [] : [`What is unclear:\n${quoted(danger!.target)}`]),
    `Decide this first, with answer_request. Request id: ${id}`,
  ].join('\n');

const toldText = (task: TaskRecord, { command, danger }: CommandDetail): string =>
  `Task ${task.id} (${task.role}) tried a command that was stopped, because ${reasonOf(danger!.why)}. Only the owner can decide about it and sees it already, so leave it to them. Without their answer it is declined. ${titled(task)}\nThe command:\n${quoted(clip(command, MAX_TOLD))}`;

/** For the agent whose command the Manager declined. */
export const refusedText = (reason: string): string =>
  `The Manager declined it and wrote:\n${quoted(reason)}\nUnless this names another way, go on without the command, and say so in your result if something is left open.`;

/** For the agent whose request nobody answered in time. */
export const unansweredText = ({ detail }: ApprovalRecord, isOwners: boolean): string =>
  [
    `The owner did not answer in time, so it was declined and did not run.`,
    ...(detail.kind === 'command' && detail.danger ? [`It was stopped because ${DANGER_REASONS[detail.danger.why]}.`] : []),
    `Do not try the same in another way. Go on without it, and say so in your result if something is left open. If the task can't be done without it, ask ${isOwners ? 'the owner' : 'the Manager'} with ask_lead.`,
  ].join(' ');

/** What a request begins with, when the owner has it from the start. Not in a chat without a task: there the owner sits in front of it. */
export const ownerTime = (access: TurnAccess, taskId: Id | null, at: Ms): Pick<ApprovalRecord, 'ownerUntil'> => (access === 'full' && taskId !== null ? { ownerUntil: at + DECIDES_MS } : {});

export interface LeadRequests {
  /** What a new request starts with. Undefined when it is for the owner alone. */
  partFor(read: Reader, turn: { access: TurnAccess; taskId: Id | null; projectId: Id }, detail: TurnApprovalDetail): LeadPart | undefined;
  /** In the transaction that stores the request: asks the Manager, or tells it about a dangerous one of its workers. */
  created(w: Writer, access: TurnAccess, approval: ApprovalRecord, at: Ms): void;
  /** Throws unless the Manager of this project may decide about it. */
  needDecidable(read: Reader, projectId: Id, id: Id): ApprovalRecord;
  leave(w: Writer, approval: ApprovalRecord, lead: LeadPart & { did: 'passed_on' | 'no_answer' }, at: Ms): void;
  /** It is decided, or nobody waits for it any more. */
  settled(w: Writer, approval: ApprovalRecord, at: Ms): void;
  /** What has come in since this turn of the Manager began, each once in a turn. Goes along with the answer of a tool. */
  unread(caller: { projectId: Id; turnId: Id }): string | null;
  /** Passes on what the Manager doesn't answer, and has declined what the owner doesn't. `decline` returns what to do once that is stored. Returns what ends it. */
  watch(decline: (w: Writer, approval: ApprovalRecord, text: string, at: Ms) => () => void): () => void;
}

/** The side of the Manager when a worker with full access wants to run a command that nobody can judge from its text. */
export const createLeadRequests = ({ store, clock, newId, log }: Core): LeadRequests => {
  /** The turn of the Manager that was last told about a request while it ran. */
  const told = new Map<Id, Id>();

  const taskOf = (read: Reader, { taskId }: Pick<ApprovalRecord, 'taskId'>): TaskRecord | null => (taskId === null ? null : read.task(taskId));

  const withdraw = (w: Writer, { id, projectId }: ApprovalRecord, at: Ms): void => {
    told.delete(id);
    withdrawFromLead(w, projectId, ({ idempotencyKey }) => idempotencyKey === requestKey(id), at);
  };

  const leave: LeadRequests['leave'] = (w, approval, lead, at) => {
    w.leaveApproval(approval.id, lead, at + DECIDES_MS);
    const task = taskOf(w, approval);
    // One that it hasn't read for want of time stays: it can still be the first to answer.
    if (lead.did === 'passed_on' || task === null || isOwnersTask(w, task)) withdraw(w, approval, at);
    const session = need(w.session(need(w.turn(need(approval.turnId, 'turn')), 'turn').sessionId), 'session');
    emitIn(w, session, at, 'approval.created', { approval: need(w.approval(approval.id), 'approval') });
  };

  /** A turn that read it is over, and it is still open. */
  const wasIgnored = (read: Reader, id: Id): boolean => {
    const message = read.messageByKey(requestKey(id));
    return message === null || (message.deliveredTurn !== null && read.turn(message.deliveredTurn)?.state !== 'running');
  };

  const staysWithLead = (read: Reader, approval: ApprovalRecord, now: Ms): boolean => {
    const task = taskOf(read, approval);
    return now < approval.createdAt + DECIDES_MS && task !== null && !isOwnersTask(read, task) && isAble(read, approval.projectId) && !wasIgnored(read, approval.id);
  };

  /** When its time is over, with whoever has it now. */
  const endOf = (approval: ApprovalRecord): Ms => (isWithLead(approval) ? approval.createdAt + DECIDES_MS : (approval.ownerUntil ?? Infinity));
  const isDue = (read: Reader, approval: ApprovalRecord, at: Ms): boolean => at >= endOf(approval) || (isWithLead(approval) && !staysWithLead(read, approval, at));

  /** Hands on what the Manager won't answer, and declines what the owner didn't. Returns when to look again. */
  const look = (decline: Parameters<LeadRequests['watch']>[0]): Ms => {
    const at = clock();
    if (store.read.pendingApprovals({}).some(approval => isDue(store.read, approval, at))) {
      const answers = store.tx(w =>
        w.pendingApprovals({}).flatMap(approval => {
          if (!isDue(w, approval, at)) return [];
          if (!isWithLead(approval)) {
            const task = taskOf(w, approval);
            return [decline(w, approval, unansweredText(approval, task !== null && isOwnersTask(w, task)), at)];
          }
          leave(w, approval, { did: 'no_answer', reason: null }, at);
          return [];
        }),
      );
      for (const answer of answers) answer();
    }
    return Math.min(Infinity, ...store.read.pendingApprovals({}).map(approval => endOf(approval) - at));
  };

  return {
    partFor: (read, { access, taskId, projectId }, detail) => {
      if (access !== 'full' || detail.kind !== 'command' || detail.danger?.isCertain !== false || detail.command.length > MAX_LEAD_COMMAND) return undefined;
      const task = taskOf(read, { taskId });
      return task && !isOwnersTask(read, task) && isAble(read, projectId) ? { did: 'asked', reason: null } : undefined;
    },
    created: (w, access, { id, projectId, detail, lead, taskId, machineId }, at) => {
      const task = taskOf(w, { taskId });
      if (access !== 'full' || !task || detail.kind !== 'command' || !detail.danger || isOwnersTask(w, task)) return;
      const letter = { projectId, taskId, sender: 'system', recipient: 'lead' } as const;
      if (lead) post(w, newId, { ...letter, key: requestKey(id), body: askText(task, id, detail, machineId !== undefined), wakes: true }, at);
      else if (detail.danger.isCertain) post(w, newId, { ...letter, key: `danger:${id}`, body: toldText(task, detail), wakes: false }, at);
    },
    needDecidable: (read, projectId, id) => {
      const approval = need(read.approval(id), 'request');
      if (approval.projectId !== projectId) throw new OrcError('not_found', 'This request does not exist');
      const { detail, lead, status } = approval;
      if (detail.kind === 'command' && detail.danger?.isCertain) throw new OrcError('forbidden', 'This command looks destructive, so only the owner can decide about it');
      const task = taskOf(read, approval);
      if (!lead || !task || isOwnersTask(read, task)) throw new OrcError('forbidden', 'This request is for the owner');
      if (status !== 'pending') throw new OrcError('conflict', status === 'expired' ? 'Its worker no longer waits for this' : 'This request was already decided');
      if (!canLeadAnswer(approval)) throw new OrcError('conflict', 'You passed this on, so the owner decides');
      return approval;
    },
    leave,
    settled: withdraw,
    unread: ({ projectId, turnId }) => {
      const fresh = store.read.pendingApprovals({ projectId }).flatMap(approval => {
        if (!canLeadAnswer(approval) || told.get(approval.id) === turnId) return [];
        const message = store.read.messageByKey(requestKey(approval.id));
        return message?.deliveredTurn === null ? [{ id: approval.id, body: message.body }] : [];
      });
      if (fresh.length === 0) return null;
      for (const { id } of fresh) told.set(id, turnId);
      return fresh.map(({ body }) => body).join('\n\n');
    },
    watch: decline => {
      let on = true;
      let queued = false;
      let timer: NodeJS.Timeout | undefined;
      const pass = (): void => {
        queued = false;
        if (!on) return;
        clearTimeout(timer);
        let next = RETRY_MS;
        try {
          next = look(decline);
        } catch (error) {
          log('error', 'Requests with a time limit could not be looked through', describeError(error));
        }
        if (next === Infinity) return;
        timer = setTimeout(pass, Math.max(next, 0) + 1);
        timer.unref();
      };
      // Not at once: this runs inside the call that stored the event.
      const unsubscribe = store.subscribe(events => {
        if (queued || !events.some(({ type }) => RELEVANT.has(type))) return;
        queued = true;
        setImmediate(pass);
      });
      pass();
      return () => {
        on = false;
        unsubscribe();
        clearTimeout(timer);
      };
    },
  };
};
