import { answerKey, askedKey, contactsOf, DECIDES_MS, letteredOptions, OrcError, taskAddress, taskIdOf, type AgentAddress, type EventType, type Id, type MessageView, type Ms, type QuestionAnswer, type QuestionOption, type QuestionRecord, type QuestionView, type Reader, type Sender, type Writer } from '@orc/contracts';
import type { Core } from '../core.ts';
import { watchDue } from '../due.ts';
import { need, needMainProject } from '../emit.ts';
import type { Handlers } from '../http/routes.ts';
import { isLeadAble, LEAD_ABLE_EVENTS } from '../lead/able.ts';
import { openHold, releaseHold } from './holds.ts';
import { post } from './post.ts';
import { isOver, isOwnersTask, needTask, withdrawFromLead } from './steps.ts';
import { quoted } from './text.ts';

export interface Asking {
  projectId: Id;
  sessionId: Id;
  turnId: Id;
  audience: 'owner' | 'lead';
  /** With audience `lead`: another role is asked instead of the Manager. */
  askedRole?: string;
  askedBy: AgentAddress;
  context?: string | null;
  body: string;
  options: QuestionOption[];
  multiple?: boolean;
  /** They don't start another turn before the answer. */
  taskIds: Id[];
}

export interface Questions {
  /** The holds are made here and not when the turn ends: an answer can be faster than that, and a crash in between would lose them. */
  ask(w: Writer, asking: Asking, at: Ms): Id;
  /** `conflict` when it has an answer. `from`: where a role gave it, for the transcripts. */
  answer(w: Writer, id: Id, by: Sender, text: string, at: Ms, from?: { sessionId: Id; source: MessageView['source'] }): void;
  /** Those to the Manager that it may no longer answer go to the owner. Those to a role that may no longer be asked, or has no account any more, end. */
  teamChanged(w: Writer, projectId: Id, at: Ms): void;
  /** For the worker of a task that is over: nobody has to answer any more. */
  close(w: Writer, taskId: Id, why: string, at: Ms): void;
  /** Shows the owner what a worker has asked the Manager without an answer in time, and ends the wait for another role. Returns what ends it. */
  watch(): () => void;
  handlers: Handlers;
}

/** What brings a question with a time limit, or takes the Manager away from one. */
const RELEVANT: ReadonlySet<EventType> = new Set<EventType>(['question.created', 'turn.ended', ...LEAD_ABLE_EVENTS]);

/** The Manager had it first, and may still answer: the first answer counts. */
export const isPassedOn = (read: Reader, { audience, askedBy }: Pick<QuestionRecord, 'audience' | 'askedBy'>): boolean => {
  const taskId = taskIdOf(askedBy);
  const task = taskId === null ? null : read.task(taskId);
  return audience === 'owner' && task !== null && !isOwnersTask(read, task);
};

/** All that was asked, for an agent that may not remember it. The letters are those the owner sees. */
const wholeQuestion = ({ context, body, options }: QuestionRecord): string => [context, body, letteredOptions(options).join('\n')].filter(Boolean).join('\n\n');

/** What the asker reads. One option stays its bare label. Several stand on a line each, because a label can contain a comma. */
const answerText = ({ options, multiple }: QuestionRecord, { answer, chosen = [] }: QuestionAnswer): string => {
  if (chosen.some(label => !options.some(option => option.label === label))) throw new OrcError('invalid', 'This is not an option of the question');
  const labels = [...new Set(chosen)];
  if (!multiple && labels.length > 1) throw new OrcError('invalid', 'Only one option can be chosen');
  if (labels.length === 0) return answer ?? '';
  if (!multiple && answer === undefined) return labels[0]!;
  // In the order of the question, whatever was ticked first.
  const lines = options.filter(({ label }) => labels.includes(label)).map(({ label }) => `- ${label.replace(/\s+/g, ' ').trim()}`);
  return [`Chosen:\n${lines.join('\n')}`, ...(answer === undefined ? [] : [`Added:\n${answer}`])].join('\n\n');
};

export const createQuestions = ({ store, clock, newId, log }: Core): Questions => {
  const view = (w: Writer, id: Id): QuestionView => need(w.questionView(id), 'question');

  const settle = (w: Writer, question: QuestionRecord, text: string, by: 'owner' | 'system', at: Ms): void => {
    w.answerQuestion(question.id, text, at);
    if (question.askedRole !== null) w.withdrawMessage(askedKey(question.id));
    // Otherwise it would be woken for a question that has its answer.
    else if (by === 'owner') withdrawFromLead(w, question.projectId, ({ idempotencyKey }) => idempotencyKey === askedKey(question.id), at);
    for (const hold of w.activeHolds({ questionId: question.id }, at)) releaseHold(w, hold.id, by, at);
    w.emit({ type: 'question.answered', payload: { question: view(w, question.id) }, projectId: question.projectId, sessionId: question.sessionId, at });
  };

  const answer: Questions['answer'] = (w, id, by, text, at, from) => {
    const question = need(w.question(id), 'question');
    if (question.answeredAt !== null) throw new OrcError('conflict', 'This question already has an answer');
    // What the Manager asked about tasks that are the owner's by now: it can't pass the answer on to them.
    const theirs = question.askedBy !== 'lead' ? [] : w.activeHolds({ questionId: id }, at).flatMap(hold => {
      const task = hold.taskId === null ? null : w.task(hold.taskId);
      return task && !isOver(task) && isOwnersTask(w, task) ? [task.id] : [];
    });
    settle(w, question, text, by === 'owner' ? 'owner' : 'system', at);
    for (const other of theirs) {
      const letter = { projectId: question.projectId, taskId: other, recipient: taskAddress(other) };
      post(w, newId, { ...letter, key: `question:${id}:${other}`, sender: 'system', body: `The next message answers this question about your task:\n${quoted(wholeQuestion(question))}`, wakes: false }, at);
      post(w, newId, { ...letter, key: `answer:${id}:${other}`, sender: by, body: text, wakes: true }, at);
    }
    const taskId = taskIdOf(question.askedBy);
    if (taskId !== null && isOver(need(w.task(taskId), 'task'))) return;
    const letter = { projectId: question.projectId, taskId, recipient: question.askedBy };
    // The question goes along as a message of its own. A new session doesn't know it, and among the
    // words of the owner it would let an agent put its own text into the owner's mouth.
    post(w, newId, { ...letter, key: `question:${id}`, sender: 'system', body: `The next message answers this question of yours:\n${quoted(wholeQuestion(question))}`, wakes: false }, at);
    post(w, newId, { ...letter, ...from, key: answerKey(id), sender: by, body: text, wakes: true }, at);
  };

  const passToOwner = (w: Writer, { id, projectId, sessionId }: QuestionRecord, at: Ms): void => {
    w.passQuestionToOwner(id);
    for (const { releasedAt: _, ...hold } of w.activeHolds({ questionId: id }, at)) w.emit({ type: 'hold.created', payload: { hold }, projectId, at });
    w.emit({ type: 'question.created', payload: { question: view(w, id) }, projectId, sessionId, at });
  };

  /** Of a worker, to the Manager or another role. What the Manager itself asked has no part in this. */
  const timed = (read: Reader): QuestionRecord[] => read.openQuestions({ audience: 'lead' }).filter(({ askedBy }) => taskIdOf(askedBy) !== null);
  /** The role works on its answer at this moment. The end of that turn leads to another look. */
  const isBeingAnswered = (read: Reader, { id, askedRole }: QuestionRecord): boolean => {
    const turnId = askedRole === null ? null : read.messageByKey(askedKey(id))?.deliveredTurn;
    return turnId != null && read.turn(turnId)?.state === 'running';
  };
  const giveUp = (w: Writer, question: QuestionRecord, at: Ms): void => {
    if (question.askedRole === null) passToOwner(w, question, at);
    else answer(w, question.id, 'system', `The role "${question.askedRole}" did not answer in time. Go on without its answer, or ask somebody else.`, at);
  };

  const look = (): Ms => {
    const at = clock();
    const isDue = (read: Reader, question: QuestionRecord): boolean =>
      (at >= question.createdAt + DECIDES_MS && !isBeingAnswered(read, question)) || (question.askedRole === null && !isLeadAble(read, question.projectId));
    if (timed(store.read).some(question => isDue(store.read, question))) {
      store.tx(w => {
        for (const question of timed(w)) if (isDue(w, question)) giveUp(w, question, at);
      });
    }
    return Math.min(Infinity, ...timed(store.read).filter(question => !isBeingAnswered(store.read, question)).map(({ createdAt }) => createdAt + DECIDES_MS - at));
  };

  return {
    watch: () => watchDue({ store, log }, { relevant: RELEVANT, look, failure: 'Questions of workers could not be looked through' }),
    ask: (w, { taskIds, askedRole = null, ...asking }, at) => {
      const id = newId();
      w.createQuestion({ id, ...asking, askedRole, createdAt: at });
      const kind = asking.audience === 'owner' ? 'owner_question' : 'lead_question';
      const reason = askedRole === null ? '' : `Waits for the answer of ${w.role(asking.projectId, askedRole)?.title ?? askedRole}`;
      for (const taskId of new Set(taskIds)) {
        openHold(w, { id: newId(), projectId: asking.projectId, taskId, questionId: id, kind, createdBy: asking.askedBy, reason, expiresAt: null, createdAt: at });
      }
      w.emit({ type: 'question.created', payload: { question: view(w, id) }, projectId: asking.projectId, sessionId: asking.sessionId, at });
      return id;
    },
    answer,
    teamChanged: (w, projectId, at) => {
      const roles = w.roles(projectId);
      for (const question of w.openQuestions({ projectId, audience: 'lead' })) {
        const { id, askedRole, askedBy } = question;
        if (askedRole !== null) {
          const asker = roles.find(({ name }) => name === need(w.session(question.sessionId), 'session').role);
          const asked = asker && contactsOf(asker, roles).find(({ name }) => name === askedRole);
          if (asked && asked.bindings.length > 0) continue;
          const why = asked ? `The role "${askedRole}" has no account any more, so it can't answer.` : `The owner no longer lets you ask the role "${askedRole}".`;
          answer(w, id, 'system', `${why} Go on without its answer, or ask somebody else.`, at);
          continue;
        }
        const taskId = taskIdOf(askedBy);
        if (taskId === null || !isOwnersTask(w, need(w.task(taskId), 'task'))) continue;
        w.withdrawMessage(askedKey(id));
        passToOwner(w, question, at);
      }
    },
    close: (w, taskId, why, at) => {
      const { projectId } = needTask(w, taskId);
      for (const question of w.openQuestions({ projectId })) if (question.askedBy === taskAddress(taskId)) settle(w, question, why, 'system', at);
    },
    handlers: {
      answerQuestion: ({ params: { id }, body }) => {
        needMainProject(store.read, need(store.read.question(id), 'question').projectId);
        return store.tx(w => {
          const question = need(w.question(id), 'question');
          // The first answer counts, so whoever comes later is told that before anything about their own.
          const text = question.answeredAt === null ? answerText(question, body) : '';
          answer(w, id, 'owner', text, clock());
          return view(w, id);
        });
      },
      answerQuestions: ({ params: { id: projectId }, body: { answers } }) => {
        needMainProject(store.read, projectId);
        if (new Set(answers.map(({ questionId }) => questionId)).size < answers.length) throw new OrcError('invalid', 'A question can be answered only once');
        return store.tx(w => {
          const at = clock();
          const answered: Id[] = [];
          // In one transaction, so that the asker finds all of them when it wakes, and starts one turn instead of one for each.
          for (const { questionId, given } of answers) {
            const question = need(w.question(questionId), 'question');
            if (question.projectId !== projectId) throw new OrcError('not_found', 'This project has no such question');
            if (question.answeredAt !== null) continue;
            answer(w, questionId, 'owner', answerText(question, given), at);
            answered.push(questionId);
          }
          if (answered.length === 0) throw new OrcError('conflict', 'These questions already have an answer');
          return { answered };
        });
      },
    },
  };
};
