import type { FakeContext, FakeScript, FakeStep } from '../script.ts';
import { sawPictures, say, think } from './pace.ts';
import { goalOf, ownerMessage, planFor } from './plan.ts';
import { readBoard, readCreatedId, readDiff, readReport, readStatus, type Board, type BoardTask } from './results.ts';

const FINISHED = new Set(['merged', 'accepted', 'closed', 'cancelled']);

const answers = (questions: Board['questions']): FakeStep[] =>
  questions.flatMap(({ id, body }): FakeStep[] => [
    say(`A worker asks: ${body}\n\nI can decide that without you.`),
    { type: 'mcp', tool: 'answer_worker', input: { questionId: id, answer: 'Keep it short and friendly. One line per fact, no exclamation marks.' } },
  ]);

/** Of the daemon: its own line in a request about a command. What an agent wrote stands one quote deeper. */
const REQUEST = /^> Decide this first, with answer_request\. Request id: (\S+)$/gm;

/** Before it looks at anything else: a worker stands still for each. */
const requests = ({ request }: FakeContext): FakeStep[] =>
  [...request.prompt.matchAll(REQUEST)].flatMap(([, requestId]): FakeStep[] => [
    say('A worker wants to clear the folder of its own build. That belongs to its task, so I allow it this once.'),
    { type: 'mcp', tool: 'answer_request', input: { requestId, decision: 'allow_once', reason: 'It only clears what its own build made, and the task needs a fresh one.' } },
  ]);

/** A line that was added and is marked as unfinished. */
export const unfinished = (patch: string): string | null => /^\+(?!\+\+).*\bTODO:?\s*(.*)$/m.exec(patch)?.[1]?.trim() ?? null;

const verdict = ({ id, title }: BoardTask, { saved, memory }: FakeContext): FakeStep[] => {
  const { headSha, patch, files } = readDiff(saved.get(`diff-${id}`));
  if (headSha === null) return [say(`I could not read the changes of "${title}", so I leave it in review.`)];
  // Where the owner merges, an approved task stays in review, and this agent is woken for other reasons too.
  memory.set(`reviewed ${id}`, headSha);
  const missing = unfinished(patch);
  if (missing !== null) {
    return [
      say(`"${title}" is not finished. The change itself says what is missing: ${missing}`),
      { type: 'mcp', tool: 'request_changes', input: { taskId: id, feedback: `Not finished yet: ${missing}. Do it and remove the TODO. The rest is fine.` } },
    ];
  }
  const changed = files.length > 0 ? files.join(', ') : 'the changes';
  return [
    say(`I read ${changed}. "${title}" does what the task asks for.`),
    { type: 'mcp', tool: 'approve_task', input: { taskId: id, headSha, note: 'Read the whole diff. It meets the acceptance criteria.' } },
  ];
};

/** It has no diff to read, and nothing to approve. */
const unchanged = ({ id, title }: BoardTask): FakeStep[] => [
  say(`"${title}" changed nothing, and nothing had to change.`),
  { type: 'mcp', tool: 'close_task', input: { taskId: id, note: 'Nothing had to change: everything is already as the task asks for it.' } },
];

const verdictOnReport = ({ id, title }: BoardTask, { saved }: FakeContext): FakeStep[] => {
  const report = readReport(saved.get(`report-${id}`));
  if (report === null) return [say(`I could not read the report of "${title}", so I leave it in review.`)];
  return [
    say(`I read the report "${title}". It answers what I asked, so the others can build on it.`),
    { type: 'mcp', tool: 'accept_report', input: { taskId: id, reportId: report.id } },
  ];
};

const review = (task: BoardTask): FakeStep[] => {
  if (task.isReport) {
    return [
      { type: 'mcp', tool: 'get_task', input: { taskId: task.id }, saveAs: `report-${task.id}` },
      think(1500),
      { type: 'next', steps: context => verdictOnReport(task, context) },
    ];
  }
  if (task.headSha === null) return unchanged(task);
  return [
    { type: 'mcp', tool: 'get_diff', input: { taskId: task.id }, saveAs: `diff-${task.id}` },
    think(1500),
    { type: 'next', steps: context => verdict(task, context) },
  ];
};

/** Changes only when it was asked: a reviewer reads them first. */
const reviews = (tasks: BoardTask[], { memory, request }: FakeContext): FakeStep[] =>
  tasks
    .filter(({ id, state, headSha }) => state === 'review' && (headSha === null || (request.prompt.includes(`Task ${id} is finished and waits for your review`) && memory.get(`reviewed ${id}`) !== headSha)))
    .flatMap(review);

/** "Hello" and "How far are you?" are not goals. */
const isGoal = (message: string): boolean => !message.endsWith('?') && (message.split(/\s+/).length >= 3 || message.length >= 15);

/** "Push it", but not a goal such as "Build a page for push messages". */
const isPush = (message: string): boolean => /^(please |now |ok,? )*push\b/i.test(message);

const PUSH_ANSWERS: Record<string, string> = {
  pushing: 'You allowed this before, so it goes online now.',
  waiting_for_owner: 'I asked for it. Look at the commits on the card and decide: nothing goes online before that.',
  nothing_to_push: 'Everything that is merged is online already.',
};

const push = (): FakeStep[] => [
  { type: 'mcp', tool: 'request_push', input: { reason: 'You asked for it in the chat.' }, saveAs: 'push' },
  { type: 'next', steps: ({ saved }) => [say(PUSH_ANSWERS[readStatus(saved.get('push')) ?? ''] ?? "I can't push this project. Its settings say why, under Pushing.")] },
];

/** One of each kind, so that the demo shows both. Nothing waits for them, and the plan goes on without an answer. */
const askOwner = ({ memory }: FakeContext): FakeStep[] => {
  if (memory.has('asked the owner')) return [];
  memory.set('asked the owner', true);
  return [
    {
      type: 'mcp',
      tool: 'ask_owner',
      input: {
        context: 'The team builds the page now. Nothing links to it yet, so visitors would not find it by themselves.',
        question: 'How should visitors get to the new page?',
        options: [
          { label: 'From the main menu', explanation: 'Always in sight. The menu gets one entry longer.', recommended: true },
          { label: 'From the end of the start page', explanation: 'The menu stays as it is, but only those who scroll down find it.' },
          { label: 'With a link that you share yourself', explanation: 'Nobody finds it by chance. Good for trying it out first.' },
        ],
        taskIds: [],
      },
    },
    {
      type: 'mcp',
      tool: 'ask_owner',
      input: {
        context: 'These are small, and each works without the others.',
        question: 'What else should the page have?',
        options: [
          { label: 'A version for printing', explanation: 'Black on white, without the menu.', recommended: true },
          { label: 'A second language', explanation: 'You would have to check the translation.' },
          { label: 'A map, with directions', explanation: 'Loads from another site, so visitors have to agree first.' },
        ],
        multiple: true,
        taskIds: [],
      },
    },
  ];
};

/** Only what isn't on the board yet: after an interrupted turn some of the tasks may already exist. */
const delegate = (message: string, board: Board, context: FakeContext): FakeStep[] => {
  const goal = goalOf(message);
  const plan = planFor(goal, board.roles);
  if (plan.length === 0) return [say('Nobody here can take a task. Add a role to the team first, then tell me the goal again.')];
  const existing = new Map(board.tasks.map(({ title, id }) => [title, id]));
  if (plan.every(({ title }) => existing.has(title))) return [];

  const ids = plan.map(({ title }) => existing.get(title) ?? null);
  const create = plan.flatMap(({ after, ...task }, place): FakeStep[] =>
    ids[place] !== null
      ? []
      : [
          {
            type: 'next',
            steps: () => {
              const dependsOn = after.flatMap(earlier => ids[earlier] ?? []);
              return [{ type: 'mcp', tool: 'create_task', input: { ...task, ...(dependsOn.length > 0 ? { dependsOn } : {}) }, saveAs: `task-${place}`, required: true }];
            },
          },
          {
            type: 'next',
            steps: ({ saved }) => {
              ids[place] = readCreatedId(saved.get(`task-${place}`));
              // Without it the order of the tasks would be lost, and nobody would notice.
              return ids[place] === null ? [{ type: 'error', text: 'create_task did not say the id of the new task' }] : [];
            },
          },
          think(600),
        ],
  );
  const list = plan.map(({ title, role, model, after }) => `- ${title} (${role}${model === undefined ? '' : ` with ${model}`}${after.length > 0 ? `, after ${after.map(earlier => plan[earlier]!.title.split(':')[0]).join(' and ')}` : ''})`);
  return [
    say(`I split "${goal.title}" into ${plan.length} tasks, each for the role that fits.`),
    ...create,
    { type: 'mcp', tool: 'save_note', input: { text: `The files of "${goal.title}" are in src/${goal.slug}, one file per task, so that tasks can run side by side.` } },
    say(`This is the plan:\n\n${list.join('\n')}\n\nThe team starts now. I will tell you when something needs you.`),
    ...askOwner(context),
    { type: 'done', text: `Planned ${plan.length} tasks for "${goal.title}".` },
  ];
};

const report = ({ tasks }: Board, { memory }: FakeContext): FakeStep[] => {
  if (tasks.length === 0) return [say('The board is empty. Tell me what you want to have, and I will plan it.')];
  const stuck = tasks.filter(({ state }) => state === 'needs_owner');
  const open = tasks.filter(({ state }) => !FINISHED.has(state));
  const approved = open.filter(({ id, state, headSha }) => state === 'review' && headSha !== null && memory.get(`reviewed ${id}`) === headSha);
  const others = open.filter(task => !stuck.includes(task) && !approved.includes(task));
  const parts = [
    open.length === 0 ? `All ${tasks.length} tasks are finished.` : `${tasks.length - open.length} of ${tasks.length} tasks are finished.`,
    ...(approved.length > 0 ? [`Ready for you to approve: ${approved.map(({ title }) => title).join('; ')}.`] : []),
    ...(others.length > 0 ? [`Still open: ${others.map(({ title }) => title).join('; ')}.`] : []),
    ...(stuck.length > 0 ? [`These need you: ${stuck.map(({ title }) => title).join('; ')}.`] : []),
  ];
  return [say(parts.join(' '))];
};

/** Of packages/core: the message that comes with an answer. */
const ANSWERED = /^> ?The next message answers this question of yours:/m;

/** Looks at the board and does what is next there, so it can go on from any state, also after a restart. */
export const managerScript: FakeScript = {
  name: 'demo-manager',
  match: { role: 'lead' },
  told: message => [say(`I read your message while I work: ${message.split('\n> ')[1] ?? ''}`)],
  steps: [
    think(1500),
    { type: 'next', steps: requests },
    { type: 'mcp', tool: 'get_board', input: {}, saveAs: 'board', required: true },
    {
      type: 'next',
      steps: context => {
        const board = readBoard(context.saved.get('board'));
        // An answer is no new goal.
        const isAnswer = ANSWERED.test(context.request.prompt);
        const message = isAnswer ? null : ownerMessage(context.request.prompt);
        const urgent = [...answers(board.questions), ...reviews(board.tasks, context)];
        const planned = message !== null && isGoal(message) && !isPush(message) ? delegate(message, board, context) : [];
        const seen = sawPictures(context.request);
        if (message !== null && isPush(message)) return [...seen, ...urgent, ...push()];
        if (planned.length > 0) return [...seen, ...urgent, ...planned];
        return [
          ...seen,
          ...(isAnswer ? [say('Thank you. I will plan with that.')] : []),
          ...urgent,
          ...(urgent.length > 0 ? [{ type: 'mcp', tool: 'get_board', input: {}, saveAs: 'board' } satisfies FakeStep] : []),
          { type: 'next', steps: later => report(readBoard(later.saved.get('board')), later) },
        ];
      },
    },
  ],
};
