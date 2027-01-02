import { buildInstructions, buildPrompt, leadPauseReason, overloadBackoff, systemHandoff, takePictures, type Recovery, type RepoRules } from '@orc/core';
import { agentRoleOf, askedKey, DIRECT_ROLE, isAnswerKey, isEditable, isOwnersRole, LEAD_QUIET_MS, LEAD_ROLE, LEAD_SHORT_CHAT, MAX_ERROR_RETRIES, MAX_LEAD_TURNS_IN_A_ROW, MAX_PICTURES, MAX_PICTURES_BYTES, OrcError, REQUEST_KEY, REVIEW_KEY, roleAddress, roleChatId, roleChatOf, roleOf, REVIEWER_ROLE, taskIdOf, type Handoff, type Id, type MachineLimits, type MessageRecord, type Ms, type ProjectRecord, type ProjectView, type Reader, type Role, type RouteRequest, type SessionRecord, type Writer } from '@orc/contracts';
import type { Brain, Known } from '../brain/brain.ts';
import type { Core } from '../core.ts';
import { emitIn, emitSession, need, needMainProject, needProject } from '../emit.ts';
import type { Handlers } from '../http/routes.ts';
import { describeError } from '../log.ts';
import type { Notes } from '../memory/notes.ts';
import { videoFactsOf, type Pictures } from '../pictures/pictures.ts';
import { effortOfTurn, modelOfTurn } from '../tasks/models.ts';
import { messageViewOf, post } from '../tasks/post.ts';
import { isPassedOn } from '../tasks/questions.ts';
import { endTaskSession, isOver, isReviewedByOwner } from '../tasks/steps.ts';
import type { Tasks } from '../tasks/tasks.ts';
import { boardAnswer } from '../team/answers.ts';
import { relationsOf, toolsFor } from '../team/tools.ts';
import { writeAccess } from '../turns/access.ts';
import type { Lane } from '../turns/dispatcher.ts';
import { canLeadAnswer } from '../turns/leadRequests.ts';
import type { Runner, TurnEnd } from '../turns/runner.ts';
import { chatName, chatState, pauseChat, resumeChat, setChatNotBefore, setChatWait, type Chat } from './chatState.ts';
import { catchUpKey, catchUpText, continuationOf, dropCatchUps, isGoingOn } from './goOn.ts';
import { lastWords, recoveryOf, turnsInARow } from './history.ts';

const MAX_TITLE = 60;
const OWNER_MESSAGES_IN_HANDOFF = 5;
const FRESH_MS = 30_000;

const titleFrom = (first: { body: string; pictures?: readonly unknown[] | undefined } | undefined): string => {
  const text = (first?.body ?? '').replace(/\s+/g, ' ').trim();
  if (text === '') return first?.pictures ? 'Pictures' : 'New chat';
  return text.length <= MAX_TITLE ? text : `${text.slice(0, MAX_TITLE - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`;
};

/** Another role hears only from people and agents who ask it something. */
const titleOf = (messages: readonly MessageRecord[], role: string): string =>
  titleFrom(messages.find(message => message.sender === 'owner') ?? (role === LEAD_ROLE ? undefined : messages[0]));

/** What a new session is about, to choose what it is told. The new messages first: only the start of a long text is looked at. */
const aboutOf = (goal: string | undefined, messages: readonly MessageRecord[]): string => [...messages.map(message => message.body), goal].join('\n');

const QUESTION_KEY = askedKey('');

const isRequest = ({ idempotencyKey }: MessageRecord): boolean => idempotencyKey.startsWith(REQUEST_KEY);

/**
 * What a role reads next. A question of another agent gets a turn of its own, so that it is clear for
 * whom the answer is. The owner comes first. The Manager reads all there is, first what a worker stands still for.
 */
const nextFor = (role: string, messages: MessageRecord[]): { messages: MessageRecord[]; questionId: Id | null } => {
  const others = messages.filter(({ idempotencyKey }) => !idempotencyKey.startsWith(QUESTION_KEY));
  const [question] = messages;
  // One commit, one review.
  if (role === REVIEWER_ROLE) return { messages: messages.slice(0, 1), questionId: null };
  if (role === LEAD_ROLE) return { messages: [...messages.filter(isRequest), ...messages.filter(message => !isRequest(message))], questionId: null };
  if (others.length > 0 || !question) return { messages: others, questionId: null };
  return { messages: [question], questionId: question.idempotencyKey.slice(QUESTION_KEY.length) };
};

/** To name the workers whose messages it reads. */
const titlesOf = (read: Reader, messages: readonly MessageRecord[]): Map<Id, string> =>
  new Map(
    messages.flatMap(({ sender }) => {
      const task = read.task(taskIdOf(sender) ?? '');
      return task ? [[task.id, task.title] as const] : [];
    }),
  );

const firstAccount = (role: Role | null): Id | null => role?.bindings.toSorted((a, b) => a.rank - b.rank)[0]?.accountId ?? null;

/**
 * Why the session can't go on after its role was saved, or null. An open session otherwise stays with
 * its account, so without this the owner could put another one first and nothing would happen.
 */
const changeOf = (session: SessionRecord, before: Role | null, after: Role): string | null => {
  const name = after.name === LEAD_ROLE ? 'the Manager' : after.title;
  if (before?.instructions !== after.instructions || before.title !== after.title) return `The instructions of ${name} were changed`;
  const first = firstAccount(after);
  // Only the Manager is told whom it can ask.
  if (after.name === LEAD_ROLE && before.contacts.join() !== after.contacts.join()) return 'The roles the Manager can ask were changed';
  return first !== null && first !== firstAccount(before) && first !== session.accountId ? `Another account was chosen for ${name}` : null;
};

/** A fresh review gets no rules of the repository and nothing anybody has noted: another task could have written those. */
const NOTHING_KNOWN = { rules: null, known: { model: null, hits: [] } satisfies Known, at: 0 };

type GoOn = NonNullable<RouteRequest<'sendMessage'>['body']['goOn']>;

const leadOf = (projectId: Id): Chat => ({ projectId, role: LEAD_ROLE });
const keyOf = ({ projectId, role }: Chat): Id => roleChatId(projectId, role);

export interface LeadParts {
  core: Core;
  runner: Runner;
  tasks: Pick<Tasks, 'message' | 'pause' | 'questions' | 'review'>;
  notes: Pick<Notes, 'contextFor'>;
  pictures: Pick<Pictures, 'keep' | 'sweep' | 'canSeeVideos'>;
  brain: Pick<Brain, 'lookUp'>;
  /** See readRepoRules. */
  readRules(project: ProjectRecord): Promise<RepoRules | null>;
  /** The scheduler should look again. */
  kick(): void;
  /** What the machine allows now, for the board. */
  limits(): MachineLimits;
}

export interface Lead {
  lane: Lane;
  /** The conversations with the other roles, and with the agent that works without the team. */
  roleLane: Lane;
  /** The owner saved this role. `before`: as it was. Its workers go on as they are. */
  roleChanged(chat: Chat, before: Role | null): void;
  /** Ends its conversation. `busy` while it answers. */
  roleDeleted(w: Writer, chat: Chat, at: Ms): void;
  /** What the open conversations of a project go on from on another computer. They stay open here. */
  handoffs(read: Reader, projectId: Id, at: Ms): ReadonlyMap<Id, Handoff>;
  handlers: Handlers;
}

/**
 * The conversations of a project that have no task: the Manager's, those the owner has with other
 * roles, which only read and answer, and the one with the agent that does the work without a team. Their side of a turn: the session, prompt, pauses and what
 * follows from an outcome.
 */
export const createLead = ({ core, runner, tasks, notes, pictures, brain, readRules, kick, limits }: LeadParts): Lead => {
  const { store, clock, newId, log } = core;
  /**
   * The repository's rules and what the index knows, read just before the turn they are for. Reading
   * takes a moment and a turn starts in a transaction, so the first try only fetches and the next one uses it.
   */
  const fetched = new Map<Id, 'reading' | { rules: RepoRules | null; known: Known; at: Ms }>();
  const fetchFor = (chat: Chat): void => {
    const { projectId, role } = chat;
    fetched.set(keyOf(chat), 'reading');
    const goal = store.read.lastRoleSession(projectId, role)?.handoff?.goal;
    const lookUp = brain.lookUp(projectId, aboutOf(goal, store.read.pendingMessages(projectId, roleAddress(role))));
    const rules = readRules(need(store.read.project(projectId), 'project'))
      .catch((error: unknown) => {
        // The owner has to be able to talk to the team also when the repository is in trouble.
        log('warn', "The repository's rules could not be read", { projectId, ...describeError(error) });
        return null;
      });
    void Promise.all([rules, lookUp]).then(([rules, known]) => {
      fetched.set(keyOf(chat), { rules, known, at: clock() });
      kick();
    });
  };
  /** Sessions that must end after their running turn, with the reason. */
  const outdated = new Map<Id, string>();

  const handoffOf = (w: Reader, session: SessionRecord, why: string, at: Ms): Handoff => {
    const words = lastWords(w, session, OWNER_MESSAGES_IN_HANDOFF);
    return systemHandoff({
      goal: words.owner.length > 0 ? `The owner's last messages, oldest first:\n${words.owner.join('\n\n')}` : session.title,
      // The goal is taken fresh each time: a chat moves on, unlike a task.
      earlier: session.handoff && { ...session.handoff, goal: '' },
      commits: [],
      files: [],
      gateRuns: [],
      headSha: null,
      openQuestions: w.openQuestions({ sessionId: session.id }).map(question => question.body),
      isChat: true,
      lastText: words.agent,
      why,
      at,
    });
  };

  /** Ends the conversation with the provider. What the next one starts from is stored with it. */
  const endSession = (w: Writer, session: SessionRecord, why: string, at: Ms): void => {
    w.updateSession(session.id, { endedAt: at, handoff: handoffOf(w, session, why, at) });
    outdated.delete(session.id);
    emitSession(w, session.id, at);
  };

  /** Ends it without a handoff, so the next one knows nothing of it. */
  const dropSession = (w: Writer, session: SessionRecord, at: Ms): void => {
    w.updateSession(session.id, { endedAt: at, handoff: null });
    outdated.delete(session.id);
    emitSession(w, session.id, at);
  };

  /** The owner wants the next one to be new. Without the team that means blank, as in the provider's own program. */
  const closeSession = (w: Writer, session: SessionRecord, why: string, at: Ms): void => {
    if (session.role === DIRECT_ROLE) dropSession(w, session, at);
    else endSession(w, session, why, at);
  };

  /**
   * The owner went back to this chat, and it can't go on after all. A new one would take over by itself, and look as
   * if it were the same. So it waits for the owner, with the messages: a pause ends with their word.
   */
  const giveUp = (w: Writer, chat: Chat, session: SessionRecord, why: string, at: Ms): void => {
    endSession(w, session, why, at);
    pauseChat(w, chat, `${why}, so the earlier chat could not go on. Your message is kept. Resume to give it to a new chat that starts with a summary of the earlier one`, at);
  };

  /**
   * Puts an ended chat, or a new one with its summary, in the place of the open one. In the transaction that stores
   * the owner's message: apart from each other, a crash could leave no chat, or a message in the wrong one.
   */
  const goOnWith = (w: Writer, { projectId, role }: Chat, { sessionId, as }: GoOn, letter: { body: string; pictures?: readonly unknown[] | undefined }, at: Ms): void => {
    const earlier = w.session(sessionId);
    if (!earlier || earlier.projectId !== projectId) throw new OrcError('not_found', 'This project has no such session');
    if (earlier.role !== role) throw new OrcError('invalid', 'This chat was with another role');
    // Another page was quicker.
    if (earlier.taskId === null && earlier.endedAt === null) return;
    const continuation = continuationOf(w, earlier);
    if (as === 'same' ? continuation.problem !== null : !continuation.canSummarize) throw new OrcError('conflict', 'Nobody can go on with this chat', continuation);
    const open = w.openRoleSession(projectId, role);
    for (const session of [open, earlier]) if (session) idleSession(w, session);
    if (open) closeSession(w, open, 'The owner went back to an earlier chat', at);
    dropCatchUps(w, projectId, role);
    const text = catchUpText(w, earlier);
    let id = earlier.id;
    if (as === 'same') {
      w.updateSession(id, { endedAt: null, archivedAt: null });
      emitSession(w, id, at);
    } else {
      id = newId();
      const accountId = need(firstAccount(w.role(projectId, role)), 'account');
      w.createSession({ id, projectId, taskId: null, role, accountId, title: titleFrom(letter), createdAt: at });
      w.updateSession(id, { handoff: earlier.handoff ?? handoffOf(w, earlier, 'The owner started a new chat', at) });
      emitSession(w, id, at, 'session.created');
    }
    // Under the id of the earlier one: a new chat can move to another account like any other.
    post(w, newId, { key: catchUpKey(earlier.id, newId()), projectId, taskId: null, sessionId: id, sender: 'system', recipient: roleAddress(role), body: text, wakes: false }, at);
  };

  /** Nothing in this chat with the Manager is open any more, and it costs more to go on with it than to begin anew. */
  const isDone = (read: Reader, { projectId, role }: Chat, session: SessionRecord, at: Ms): boolean => {
    const last = read.lastTurn(session.id);
    if (role !== LEAD_ROLE || last?.state !== 'ok' || last.endedAt === null || at - last.endedAt <= LEAD_QUIET_MS) return false;
    if ((session.context?.used ?? LEAD_SHORT_CHAT) < LEAD_SHORT_CHAT) return false;
    const waits = read.pendingMessages(projectId, roleAddress(role)).some(({ wakes }) => wakes);
    return !waits && !isGoingOn(read, session) && read.openQuestions({ projectId }).length === 0 && read.tasks({ projectId }).every(isOver);
  };

  /** Before the owner's message is stored, which then begins the new chat. The old one stays with the past ones, and the owner can go back to it. */
  const renewDone = (w: Writer, chat: Chat, letter: { body: string; pictures?: readonly unknown[] | undefined }, at: Ms): void => {
    const { projectId, role } = chat;
    const session = w.openRoleSession(projectId, role);
    if (!session || !isDone(w, chat, session, at)) return;
    endSession(w, session, 'Nothing was open for an hour, so a new chat was started', at);
    const id = newId();
    w.createSession({ id, projectId, taskId: null, role, accountId: session.accountId, title: titleFrom(letter), createdAt: at });
    w.updateSession(id, { handoff: need(w.session(session.id), 'session').handoff });
    emitSession(w, id, at, 'session.created');
    const body = 'This is a new chat. It starts with a summary, because nothing was open for more than an hour and the earlier chat would cost more with each message. That one is in the past sessions, where you can go on with it.';
    post(w, newId, { key: `renewed:${id}`, projectId, taskId: null, sessionId: id, sender: 'system', recipient: 'owner', body, wakes: false }, at);
  };

  const reply = (w: Writer, chat: Chat, questionId: Id, { answer, outcome, session, turnId }: TurnEnd, at: Ms): void => {
    // After any other end the question returns to the inbox. It may also have been answered by the owner meanwhile.
    if (outcome !== 'ok') return;
    // Many agents may ask one after the other. The limit is for turns that lead nowhere.
    if (chatState(w, chat).pausedReason === null) w.updateRoleChat(chat.projectId, chat.role, { pausedReason: null });
    if (w.question(questionId)?.answeredAt !== null) return;
    if (answer) {
      const source = answer.block === null ? null : { turnId, block: answer.block };
      tasks.questions.answer(w, questionId, roleAddress(chat.role), answer.text, at, { sessionId: session.id, source });
    } else tasks.questions.answer(w, questionId, 'system', `${chatName(w, chat)} had no answer. Go on without it, or ask somebody else.`, at);
  };

  const onEnd = (chat: Chat, questionId: Id | null) => (w: Writer, end: TurnEnd, at: Ms): void => {
    const { projectId, role } = chat;
    const { session, turnId, outcome, errorKind, stoppedBy, reason, answer } = end;
    if (questionId !== null) reply(w, chat, questionId, end, at);
    else if (answer) {
      const source = answer.block === null ? null : { turnId, block: answer.block };
      const letter = { projectId, taskId: null, sessionId: session.id, sender: roleAddress(role), recipient: 'owner' } as const;
      post(w, newId, { ...letter, key: `turn:${turnId}:answer`, body: answer.text, badge: 'update', source, wakes: false }, at);
    }

    const { notBefore, pausedReason } = chatState(w, chat);
    // Otherwise the same message would start it again at once.
    if (stoppedBy === 'danger' && reason !== null) pauseChat(w, chat, reason, at);
    if (outcome === 'ok') {
      if (notBefore !== null) setChatNotBefore(w, chat, null);
    } else if (errorKind === 'overloaded') {
      const earlier = turnsInARow(w, session.id, turn => turn.errorKind === 'overloaded') - 1;
      setChatNotBefore(w, chat, overloadBackoff({ earlier: Math.max(0, earlier), retryAfterMs: end.retryAfterMs, random: Math.random(), now: at }));
    } else if (outcome === 'error' && errorKind !== 'auth') {
      // A lost login makes the scheduler wait by itself. Everything else is tried once more.
      const failures = turnsInARow(w, session.id, turn => turn.state === 'error' && turn.errorKind !== 'overloaded' && turn.errorKind !== 'auth');
      if (failures > MAX_ERROR_RETRIES && pausedReason === null) {
        pauseChat(w, chat, `${chatName(w, chat)} failed ${failures} times in a row: ${reason ?? 'no reason was given'}`, at);
      }
    }

    const over = errorKind === 'context_full' ? 'The conversation had become too long' : errorKind === 'session_lost' ? 'The provider no longer had the conversation' : null;
    if (over !== null && isGoingOn(w, session)) giveUp(w, chat, session, over, at);
    else if (over !== null) endSession(w, session, over, at);
    else {
      const change = outdated.get(session.id);
      if (change !== undefined) endSession(w, session, change, at);
    }
  };

  /** Each has a conversation of its own, and always ends with a word on the change: its own or the question to the owner. */
  const onReviewEnd = (chat: Chat, letter: Id) => (w: Writer, end: TurnEnd, at: Ms): void => {
    const { session, outcome, errorKind, stoppedBy } = end;
    dropSession(w, session, at);
    const asked = w.message(letter);
    if (!asked) return;
    const { fresh } = tasks.review;
    if (outcome === 'ok') {
      if (fresh.isOpen(w, asked)) fresh.giveUp(w, asked, 'The fresh review ended without a verdict', at);
    } else if (errorKind === 'overloaded') {
      setChatNotBefore(w, chat, overloadBackoff({ earlier: asked.attempts, retryAfterMs: end.retryAfterMs, random: Math.random(), now: at }));
    } else if (stoppedBy === 'danger' || errorKind === 'context_full' || (outcome !== 'limit' && errorKind !== 'auth' && asked.attempts > MAX_ERROR_RETRIES)) {
      fresh.giveUp(w, asked, `The fresh review failed: ${end.reason ?? 'no reason was given'}`, at);
    }
  };

  /** When its last turns were all cut short, such as by restarts, the loop limit alone would be an untrue reason. */
  const interruptedReason = (read: Reader, chat: Chat): string | null => {
    const session = read.openRoleSession(chat.projectId, chat.role);
    const times = session ? turnsInARow(read, session.id, turn => turn.state === 'interrupted') : 0;
    if (!session || times < MAX_LEAD_TURNS_IN_A_ROW) return null;
    return `${chatName(read, chat)} was interrupted ${times} times in a row. The last time: ${read.lastTurn(session.id)?.reason ?? 'no reason was given'}. Resume it or send it a message to continue.`;
  };

  /**
   * A question, a request for a review or one about a command comes back to the inbox when the turn that read it
   * was cut short. Meanwhile somebody else may have answered it, or it may have gone to the owner. Returns
   * whether there was one.
   */
  const withdrawSettled = (w: Writer, { projectId, role }: Chat): boolean => {
    const waiting = w.pendingMessages(projectId, roleAddress(role));
    const isReview = ({ idempotencyKey }: MessageRecord): boolean => idempotencyKey.startsWith(REVIEW_KEY);
    const settled = waiting.filter((message, i) => {
      if (role === REVIEWER_ROLE) return !tasks.review.fresh.isOpen(w, message);
      const { idempotencyKey, taskId } = message;
      if (isReview(message)) {
        const task = taskId === null ? null : w.task(taskId);
        return !task || task.state !== 'review' || isReviewedByOwner(w, task) || waiting.slice(i + 1).some(later => later.taskId === taskId && isReview(later));
      }
      if (isRequest(message)) return !canLeadAnswer(w.approval(idempotencyKey.slice(REQUEST_KEY.length)));
      if (!idempotencyKey.startsWith(QUESTION_KEY)) return false;
      const question = w.question(idempotencyKey.slice(QUESTION_KEY.length));
      return !question || question.answeredAt !== null || (question.askedRole ?? LEAD_ROLE) !== role || (question.audience !== 'lead' && !isPassedOn(w, question));
    });
    for (const { idempotencyKey } of settled) w.withdrawMessage(idempotencyKey);
    return settled.length > 0;
  };

  const start = (chat: Chat, accountId: Id): void => {
    const { projectId, role: roleName } = chat;
    const isReviewer = roleName === REVIEWER_ROLE;
    const ready = isReviewer ? NOTHING_KNOWN : fetched.get(keyOf(chat));
    if (ready === 'reading') return;
    // Old ones are left over from a turn that had to wait after all.
    if (ready === undefined || (!isReviewer && clock() - ready.at > FRESH_MS)) return fetchFor(chat);
    fetched.delete(keyOf(chat));
    const launch = store.tx(w => {
      const at = clock();
      const project = need(w.project(projectId), 'project');
      if (withdrawSettled(w, chat) && !w.pendingMessages(projectId, roleAddress(roleName)).some(({ wakes }) => wakes)) {
        setChatWait(w, chat, [], null, at);
        return null;
      }
      const { turnsInARow: turns, answersInARow } = chatState(w, chat);
      // Each of its turns is about another commit, and the corrective passes of a task end those.
      const tired = isReviewer ? null : leadPauseReason(turns, chatName(w, chat), answersInARow);
      if (tired !== null) {
        pauseChat(w, chat, interruptedReason(w, chat) ?? tired, at);
        return null;
      }
      const role = need(w.role(projectId, roleName), 'role');
      const { messages, questionId } = nextFor(roleName, w.pendingMessages(projectId, roleAddress(roleName)));
      const relations = relationsOf(role, w.roles(projectId));

      let session = w.openRoleSession(projectId, roleName);
      if (session && isReviewer) {
        // Left by a crash. It must not know anything of another change.
        dropSession(w, session, at);
        session = null;
      }
      let recovery: Recovery | null = null;
      const isBack = session !== null && isGoingOn(w, session);
      if (session && session.accountId !== accountId && !w.lastTurn(session.id)) {
        // Made for a summary. No provider knows it yet, so nothing is lost.
        w.updateSession(session.id, { accountId });
        emitSession(w, session.id, at);
        session = need(w.session(session.id), 'session');
      }
      if (session && session.accountId !== accountId) {
        if (isBack) {
          giveUp(w, chat, session, `Its account "${w.account(session.accountId)?.alias ?? 'removed'}" can not work now`, at);
          return null;
        }
        endSession(w, session, 'The work moved to another account', at);
        session = null;
      }
      if (session) {
        recovery = recoveryOf(w, session.id);
      } else {
        const last = w.lastRoleSession(projectId, roleName);
        // One without a handoff belonged to a deleted role of the same name.
        const earlier = last?.handoff ? last : null;
        recovery = earlier && recoveryOf(w, earlier.id);
        const id = newId();
        w.createSession({ id, projectId, taskId: null, role: roleName, accountId, title: (isReviewer && w.task(messages[0]?.taskId ?? '')?.title) || titleOf(messages, roleName), createdAt: at });
        // Kept with the new session too: its first turn may fail before the provider has read it.
        if (earlier) w.updateSession(id, { handoff: earlier.handoff });
        emitSession(w, id, at, 'session.created');
        session = need(w.session(id), 'session');
      }

      setChatWait(w, chat, [], null, at);
      const agent = agentRoleOf(session);
      // There is no task to choose one for, so Auto leaves it to the provider.
      // The fresh review works with what the owner chose for the Manager.
      const chosen = isReviewer ? need(w.role(projectId, LEAD_ROLE), 'role') : role;
      const model = modelOfTurn(w, chosen, accountId, null);
      const attached = w.pictures(messages.map(message => message.id));
      const turn = takePictures(session.id, [], messages.map(message => ({ message, pictures: attached.filter(({ messageId }) => messageId === message.id) })));
      return runner.begin(w, {
        sessionId: session.id,
        prompt: buildPrompt({
          role: agent,
          start:
            session.providerRef === null
              ? {
                  task: null,
                  gates: [],
                  handoff: session.handoff,
                  context: isReviewer ? null : notes.contextFor(w, projectId, aboutOf(session.handoff?.goal, messages), ready.known, at),
                  // As get_board answers it. Only here: repeated in a later turn it would only cost. Another role is seldom asked about it.
                  board: agent === 'lead' ? JSON.stringify(boardAnswer(w, projectId, agent, at, limits())) : undefined,
                }
              : null,
          // A lot can have happened since it last looked.
          board: isBack && agent === 'lead' && session.providerRef !== null ? JSON.stringify(boardAnswer(w, projectId, agent, at, limits())) : undefined,
          recovery,
          messages: turn.messages,
          videos: videoFactsOf(w, turn.attach),
          canSeeVideos: pictures.canSeeVideos(),
          taskTitles: titlesOf(w, turn.messages),
        }),
        messageIds: turn.messages.map(message => message.id),
        pictures: turn.attach,
        lostPictures: turn.lost,
        instructions: buildInstructions({
          role: agent,
          projectName: project.name,
          tools: toolsFor(agent, relations.contacts),
          relations,
          roleName: role.name,
          roleTitle: role.title,
          roleInstructions: role.instructions,
          projectRules: project.rules,
          repoRules: ready.rules,
          hasTodo: project.agentTodos,
        }),
        cwd: project.rootPath,
        // Also for a role that writes in its tasks, and whatever the approval mode: only a task has a folder of its own.
        // The owner chose to have the direct agent in the project's folder, as if they had started it there.
        ...(agent === 'direct' ? writeAccess(project.approvalMode) : { access: 'read' as const }),
        isDirect: agent === 'direct',
        model,
        effort: effortOfTurn(w, chosen, accountId, model, null),
        onEnd: isReviewer ? onReviewEnd(chat, need(messages[0], 'message').id) : onEnd(chat, questionId),
      });
    });
    launch?.();
  };

  const idleSession = (w: Writer, session: SessionRecord): void => {
    if (w.runningTurn(session.id)) throw new OrcError('busy', 'The agent is still working. Stop it first');
  };
  const laneOf = (chatOf: (id: Id) => Chat): Lane => ({
    start: (id, accountId) => start(chatOf(id), accountId),
    wait: ({ id, reasons, until }) => {
      store.tx(w => {
        const chat = chatOf(id);
        setChatWait(w, chat, reasons, until, clock());
        // Its last account can also go away with the account itself.
        if (reasons.some(({ code }) => code === 'no_binding')) tasks.questions.teamChanged(w, chat.projectId, clock());
      });
    },
  });
  const needChat = (chat: Chat): Chat => {
    needMainProject(store.read, chat.projectId);
    need(store.read.role(chat.projectId, chat.role), 'role');
    return chat;
  };
  const resumed = (chat: Chat): ProjectView => {
    store.tx(w => resumeChat(w, needChat(chat), clock()));
    return need(store.read.projectView(chat.projectId), 'project');
  };
  const startAnew = (chat: Chat): { ok: true } => {
    const { projectId, role } = needChat(chat);
    store.tx(w => {
      const session = w.openRoleSession(projectId, role);
      if (!session) return;
      idleSession(w, session);
      closeSession(w, session, 'The owner started a new chat', clock());
    });
    return { ok: true };
  };
  const needSession = (id: Id): SessionRecord => {
    const session = need(store.read.session(id), 'session');
    needProject(store.read, session.projectId);
    return session;
  };

  /** Throws unless the owner may still change this message. */
  const needEditable = (read: Reader, projectId: Id, id: Id): MessageRecord => {
    needMainProject(read, projectId);
    const message = need(read.message(id), 'message');
    if (message.projectId !== projectId) throw new OrcError('not_found', 'This project has no such message');
    if (message.sender !== 'owner') throw new OrcError('rule_broken', 'Only your own messages can be changed');
    if (isAnswerKey(message.idempotencyKey)) throw new OrcError('rule_broken', 'An answer to a question can not be changed');
    if (!isEditable(message)) throw new OrcError('expired', 'The agent has already read this message');
    return message;
  };

  return {
    lane: laneOf(leadOf),
    roleLane: laneOf(roleChatOf),
    roleDeleted: (w, { projectId, role }, at) => {
      const session = w.openRoleSession(projectId, role);
      if (!session) return;
      idleSession(w, session);
      // A new role of this name must not go on from it.
      dropSession(w, session, at);
    },
    handoffs: (read, projectId, at) =>
      new Map(
        [...new Set([...read.roles(projectId).map(({ name }) => name), DIRECT_ROLE])].flatMap(role => {
          const session = read.openRoleSession(projectId, role);
          return session ? [[session.id, handoffOf(read, session, 'The project moved to another computer', at)] as const] : [];
        }),
      ),
    roleChanged: ({ projectId, role }, before) => {
      const after = need(store.read.role(projectId, role), 'role');
      const retire = (session: SessionRecord | null, changeIn: (session: SessionRecord) => string | null): void => {
        const change = session && changeIn(session);
        if (!change) return;
        if (store.read.runningTurn(session.id)) outdated.set(session.id, change);
        else store.tx(w => endSession(w, session, change, clock()));
      };
      retire(store.read.openRoleSession(projectId, role), session => changeOf(session, before, after));
      // A session is told once which roles are not the Manager's.
      if (isOwnersRole(before) !== isOwnersRole(after)) retire(store.read.openLeadSession(projectId), () => 'The owner changed who reports to the Manager');
    },
    handlers: {
      sendMessage: ({ params: { id: projectId }, body: { idempotencyKey, to, body, pictures: uploads, video, mode, goOn } }) => {
        needMainProject(store.read, projectId);
        const taskId = taskIdOf(to);
        if (roleOf(to) === REVIEWER_ROLE) throw new OrcError('rule_broken', 'Nobody can write to a fresh review: it must judge the change alone');
        const chat = taskId === null ? needChat({ projectId, role: roleOf(to) ?? LEAD_ROLE }) : null;
        if (chat && !need(store.read.role(projectId, chat.role), 'role').active) throw new OrcError('conflict', 'This role is switched off. Switch it on to write to it');
        if (goOn && !chat) throw new OrcError('invalid', 'Only a chat without a task can go on');
        const kept = pictures.keep(projectId, uploads, video);
        const letter = { body: body.trim() === '' ? '' : body, ...(kept.length > 0 && { pictures: kept }) };
        try {
          if (!chat) return tasks.message({ projectId, to, taskId: taskId!, key: idempotencyKey, mode, ...letter });
          const { message, created } = store.tx(w => {
            const at = clock();
            // A repeated one has done it already.
            if (!w.messageByKey(idempotencyKey)) {
              if (goOn) goOnWith(w, chat, goOn, letter, at);
              else renewDone(w, chat, letter, at);
            }
            const sent = post(w, newId, { key: idempotencyKey, projectId, taskId: null, sender: 'owner', recipient: to, ...letter, wakes: true }, at);
            const { sender, recipient } = sent.message;
            if (sent.message.projectId !== projectId || sender !== 'owner' || recipient !== to) throw new OrcError('conflict', 'This key was used for another message');
            if (sent.created) resumeChat(w, chat, at);
            return sent;
          });
          const session = store.read.openRoleSession(projectId, chat.role);
          // Stored first and without a pause, so the next turn starts with it.
          if (created && session && mode === 'interrupt') runner.stop(session.id, 'Interrupted by a new message from the owner');
          if (created && session && mode === 'now') runner.tell(session.id, message.id);
          return message;
        } finally {
          // Those of a send that was refused or repeated belong to no message.
          if (kept.length > 0) pictures.sweep();
        }
      },
      editMessage: ({ params: { id: projectId, messageId }, body: { body, keepPictures, pictures: uploads, video } }) => {
        // Looked at twice: a refused one writes no files, and only inside the transaction is it sure that no turn takes it.
        needEditable(store.read, projectId, messageId);
        const added = pictures.keep(projectId, uploads, video);
        try {
          return store.tx(w => {
            const { pictures: attached = [] } = needEditable(w, projectId, messageId);
            const kept = attached.filter(({ id }) => keepPictures.includes(id));
            if (keepPictures.some(id => !kept.some(picture => picture.id === id))) throw new OrcError('conflict', 'A picture of this message was removed meanwhile');
            const bytes = [...kept, ...added].reduce((sum, picture) => sum + picture.bytes, 0);
            if (bytes > MAX_PICTURES_BYTES) throw new OrcError('invalid', 'The pictures are too large together');
            const all = [...kept, ...added];
            if (all.filter(picture => !picture.video).length > MAX_PICTURES) throw new OrcError('invalid', `A message can have ${MAX_PICTURES} pictures at most`);
            if (new Set(all.flatMap(picture => picture.video?.id ?? [])).size > 1) throw new OrcError('invalid', 'A message can have one video');
            const message = messageViewOf(w.editMessage(messageId, { body: body.trim() === '' ? '' : body, keepPictures, pictures: added }));
            w.emit({ type: 'message.updated', payload: { message }, projectId, sessionId: message.sessionId, at: clock() });
            return message;
          });
        } finally {
          // Those that were taken off, or came with a refused change, belong to no message.
          pictures.sweep();
        }
      },
      resumeLead: ({ params: { id } }) => resumed(leadOf(id)),
      newLeadSession: ({ params: { id } }) => startAnew(leadOf(id)),
      resumeRole: ({ params: { id, name } }) => resumed({ projectId: id, role: name }),
      newRoleSession: ({ params: { id, name } }) => startAnew({ projectId: id, role: name }),
      interruptSession: ({ params }) => {
        const session = needSession(params.id);
        // An agent that is at work can always be stopped.
        if (!store.read.runningTurn(session.id)) needMainProject(store.read, session.projectId);
        if (session.taskId !== null) return { interrupted: tasks.pause(session) };
        if (!store.read.runningTurn(session.id)) return { interrupted: false };
        // First the pause: after a crash in between, the agent must not start again.
        store.tx(w => {
          if (session.role !== REVIEWER_ROLE) return pauseChat(w, session, 'Stopped by you', clock());
          // Nobody could resume it, so the owner has to decide now.
          const turn = need(w.runningTurn(session.id), 'turn');
          for (const letter of w.turnMessages(turn.id)) tasks.review.fresh.giveUp(w, letter, 'You stopped the fresh review', clock(), true);
        });
        return { interrupted: runner.stop(session.id, 'Stopped by the owner') };
      },
      listSessions: ({ params: { id }, query: { archived, q } }) => {
        needProject(store.read, id);
        return { sessions: store.read.sessionViews({ projectId: id, archived, ...(q !== undefined && { query: q }) }) };
      },
      archiveEndedSessions: ({ params: { id } }) => {
        needMainProject(store.read, id);
        store.tx(w => {
          const at = clock();
          for (const session of w.sessionViews({ projectId: id, archived: false })) {
            if (session.endedAt === null) continue;
            w.updateSession(session.id, { archivedAt: at });
            emitSession(w, session.id, at);
          }
        });
        return { ok: true };
      },
      continuation: ({ params: { id, sessionId } }) => {
        const session = needSession(sessionId);
        if (session.projectId !== id) throw new OrcError('not_found', 'This project has no such session');
        return continuationOf(store.read, session);
      },
      timeline: ({ params, query: { before, limit } }) =>
        store.read.timeline(needSession(params.id).id, { limit, ...(before !== undefined && { before }) }),
      updateSession: ({ params, body: { title, archived } }) => {
        const session = needSession(params.id);
        needMainProject(store.read, session.projectId);
        store.tx(w => {
          const at = clock();
          if (archived && session.endedAt === null) {
            idleSession(w, session);
            if (session.taskId === null) closeSession(w, session, 'The owner archived the chat', at);
            else if (w.task(session.taskId)?.state === 'running') throw new OrcError('busy', 'This task is being worked on. Stop it first');
            else endTaskSession(w, session.taskId, at);
          }
          w.updateSession(session.id, {
            ...(title !== undefined && { title }),
            ...(archived !== undefined && { archivedAt: archived ? (session.archivedAt ?? at) : null }),
          });
          emitSession(w, session.id, at);
        });
        return need(store.read.sessionView(session.id), 'session');
      },
    },
  };
};
