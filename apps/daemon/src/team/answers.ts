import { isOwnersRole, isWithLead, LEAD_ROLE, letteredOptions, readingApplies, roleAddress, shownMachineNames, taskIdOf, type AccountState, type AccountView, type AgentRole, type DiffPage, type Id, type MachineLimits, type Ms, type Note, type ProjectSearchHit, type Reader, type ReviewFlag, type Role, type SchedulerInput, type Sha, type TaskView } from '@orc/contracts';
import type { Explored } from '@orc/brain';
import { clockTime } from '@orc/core';
import { need, needProject } from '../emit.ts';
import { choicesOf, effortsOf, latestOf, modelFacts } from '../tasks/models.ts';
import { holdsOn } from '../tasks/holds.ts';
import { isOver, isOwnersTask } from '../tasks/steps.ts';
import { cut } from '../tasks/text.ts';

// What the tools that only read answer. Compact, because an agent pays for every word, but complete
// enough that it needn't ask again. A list that is cut says how much is missing.

const MAX_OPEN = 100;
const MAX_FINISHED = 30;
const MAX_LIST = 50;
const MAX_FILES = 200;
const MAX_CONFLICT_FILES = 10;
const MAX_MESSAGES = 10;
/** Of a patch. What a provider passes on of one tool answer is limited, and the end would be missing without a word. */
export const DIFF_PAGE_CHARS = 24_000;
const SHORT = 300;
const LONG = 2000;
/** Of a model, once for each role. Enough to tell a strong one from a small one. */
const ABOUT = 120;

/** The first of a list, and a note when there are more. */
const some = <T, R>(name: string, all: readonly T[], max: number, show: (item: T) => R): Record<string, unknown> => ({
  [name]: all.slice(0, max).map(show),
  ...(all.length > max && { [`${name}LeftOut`]: all.length - max }),
});

/** Leaves out what says nothing. */
const compact = (fields: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0)));

const dateOf = (at: Ms): string => new Date(at).toISOString().slice(0, 10);

/** What a check or merge does or waits for. In a few words, because this is on every board. The reason of a hold is listed with the holds. */
const checkLine = (read: Reader, task: TaskView, now: Ms): { doing?: string; waitsFor?: string[] } => {
  if (task.state !== 'verifying' && task.state !== 'merging') return {};
  const requests = read.pendingApprovals({ taskId: task.id });
  if (requests.some(({ detail }) => detail.kind === 'merge')) return { waitsFor: ["the owner's approval of the merge"] };
  // Its turn is over, and its requests with it. Should one be left, it keeps the merge all the same.
  if (task.state === 'merging' && requests.length > 0) return { waitsFor: [`the answer of ${requests.some(isWithLead) ? 'the Manager' : 'the owner'} to a request of its agent`] };
  if (holdsOn(read, task, now).length > 0) return { waitsFor: ['its hold, see holds'] };
  const run = read.runningGateRuns().find(({ taskId, sha }) => taskId === task.id || (task.stackTopSha !== null && sha === task.stackTopSha));
  // A gate that has to let another one go first has started as well.
  if (run && task.wait.length === 0) return { doing: run.taskId === task.id ? run.gate : `${run.gate}, together with other tasks` };
  return task.wait.length > 0 ? {} : { doing: task.state === 'merging' ? 'merging' : 'preparing the checks' };
};

const machineNames = (read: Reader): Map<Id, string> => shownMachineNames(read.machines().toSorted((a, b) => a.pairedAt - b.pairedAt));
/** Only the Manager hears where something runs: another agent may itself be on a linked computer, and that one must not learn of the others. */
const withoutNames = (read: Reader, text: string): string =>
  read
    .machines()
    .flatMap(({ id, name }) => [machineNames(read).get(id) ?? name, name])
    .toSorted((a, b) => b.length - a.length)
    .reduce((rest, name) => rest.replaceAll(name, 'another computer'), text);

/** The linked computers that help with this project, as the Manager plans with them. */
const computersOf = (read: Reader, projectId: Id, machines: SchedulerInput['machines']): Record<string, unknown>[] => {
  const names = machineNames(read);
  return read.projectHelpers(projectId).map(({ machineId }) => {
    const offer = machines?.get(machineId)?.offer;
    const running = read.openRemoteJobs({ machineId, direction: 'out' }).filter(({ kind }) => kind !== 'check').length;
    return compact({
      name: names.get(machineId),
      state: offer === undefined ? 'not connected' : offer.mode === 'custom' ? null : offer.mode === 'checks' ? 'takes only checks' : 'takes no work now',
      ...(offer?.mode === 'custom' && {
        slotsInUse: `${Math.max(running, offer.slots - offer.free)} of ${offer.slots}`,
        takes: [...offer.roles.map(role => `changes of ${role}`), ...(offer.reports ? ['reports'] : []), 'checks'],
      }),
    });
  });
};

/** What is known about its branch, so that nobody has to read a diff for it. */
const branchLine = ({ facts }: TaskView): Record<string, unknown> =>
  facts === undefined
    ? {}
    : {
        changes: `${facts.fileCount} ${facts.fileCount === 1 ? 'file' : 'files'}, +${facts.added} -${facts.removed}`,
        behindBase: facts.behind || null,
        conflictsWithBase: facts.conflicts.slice(0, MAX_CONFLICT_FILES),
      };

const taskLine = (read: Reader, task: TaskView, now: Ms, reader: AgentRole): Record<string, unknown> => {
  const shown = (text: string): string => cut(reader === 'lead' ? text : withoutNames(read, text), SHORT);
  const { id, title, role, kind, state, priority, dependsOn, headSha, wait, progressNote, lastError, correctivePasses } = task;
  return {
    id,
    title: cut(title, SHORT),
    role,
    state,
    headSha,
    ...compact({
      reportsTo: isOwnersTask(read, task) ? 'owner' : null,
      reviewedBy: !task.leadReviews && !isOver(task) ? 'the owner' : null,
      endsIn: kind === 'report' ? 'a report' : null,
      pushAllowed: task.mayPush || null,
      priority: priority === 0 ? null : priority,
      // About its next turn, so nothing is claimed about a task that is over.
      ...(!isOver(task) && modelFacts(read, task)),
      dependsOn,
      computer: reader === 'lead' && task.machineId != null && !isOver(task) ? machineNames(read).get(task.machineId) : null,
      inBacklog: (task.backlog && !isOver(task)) || null,
      waitsFor: wait.filter(({ code }) => code !== 'backlog').map(reason => shown(reason.text)),
      ...checkLine(read, task, now),
      workerSays: progressNote,
      lastError: lastError && shown(lastError),
      ...(!isOver(task) && branchLine(task)),
      correctivePassesUsed: correctivePasses === 0 ? null : correctivePasses,
    }),
  };
};

/** `slots`: of its workers, as the scheduler counts them. Null for a reader who doesn't plan with it. */
const accountLine = ({ alias, provider, status, enabled, limitedUntil, blocked, readings }: AccountView, slots: AccountState | null, now: Ms): Record<string, unknown> => ({
  name: alias,
  provider,
  ...compact({
    workerSlotsInUse: slots && `${slots.running} of ${slots.maxParallel}`,
    paused: enabled ? null : true,
    signedOut: status === 'ready' ? null : true,
    limitedUntil: limitedUntil !== null && limitedUntil > now ? clockTime(limitedUntil, now) : null,
    cannotStart: blocked.map(({ model, reason }) => `${model ?? 'default model'}: ${cut(reason, SHORT)}`),
    used: readings
      .filter(reading => reading.usedPct !== null && readingApplies(reading, now))
      .map(({ label, usedPct, resetsAt }) => `${label} ${Math.floor(usedPct as number)} %${resetsAt === null ? '' : `, resets ${clockTime(resetsAt, now)}`}`),
  }),
});

/** What the Manager can choose, so nothing for a role whose models are fixed. One that several accounts have is named once. */
const modelLines = (read: Reader, role: Role): Record<string, unknown>[] =>
  [...Map.groupBy(latestOf(choicesOf(read, role)), ({ model }) => model.id)].map(([id, same]) => {
    const about = same[0]?.model.description ?? '';
    return compact({
      id,
      account: same.map(({ alias }) => alias).join(', '),
      about: about.length <= ABOUT ? about : `${about.slice(0, ABOUT).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`,
      usual: same.some(({ model }) => model.isDefault) || null,
    });
  });

/** The levels the Manager can choose, so nothing for a role with a fixed effort. By model only where they differ. */
const effortLines = (read: Reader, role: Role): string[] => {
  const latest = effortsOf(read, role).filter(({ model }) => !model.isOlder);
  const groups = [...Map.groupBy(latest, ({ levels }) => levels.map(({ id }) => id).join(', '))];
  return groups.map(([levels, same]) => (groups.length === 1 ? levels : `${[...new Set(same.map(({ model }) => model.id))].join(', ')}: ${levels}`));
};
/** Only on a board with levels to choose from: in the instructions every other Manager would pay for it too. */
const EFFORT_HINT = 'Give a task more effort when it is hard or risky and less when it is simple. More costs more tokens. Leave it out when in doubt.';

/**
 * `reader`: only the Manager gives out tasks, so only it learns who takes them, how many can work at once,
 * and which questions are its own.
 */
export const boardAnswer = (read: Reader, projectId: Id, reader: AgentRole, now: Ms, machine: MachineLimits): Record<string, unknown> => {
  const project = needProject(read, projectId);
  const roles = read.roles(projectId);
  const mine = reader === 'lead' ? roles.filter(role => role.name !== LEAD_ROLE && role.active && !isOwnersRole(role)) : [];
  const efforts = new Map(mine.map(role => [role.name, effortLines(read, role)]));
  // Only what this team works with. The owner's other accounts and projects are none of its business.
  const bound = new Set(roles.flatMap(role => role.bindings.map(({ accountId }) => accountId)));
  const accounts = read.accountViews().filter(({ id }) => bound.has(id));
  const names = new Map(accounts.map(({ id, alias }) => [id, alias]));

  const tasks = read.tasks({ projectId }).map(({ id }) => need(read.taskView(id), 'task')).sort((a, b) => a.createdAt - b.createdAt);
  const open = tasks.filter(task => !isOver(task));
  const finished = tasks.filter(isOver);
  const shownFinished = finished.slice(-MAX_FINISHED);
  const sessions = read.sessionViews({ projectId, archived: false }).filter(({ taskId, runningTurn }) => taskId !== null && runningTurn !== null);

  // The scheduler's own count, which the page shows too. It covers all projects, and only the totals are told.
  const scheduling = reader === 'lead' ? read.schedulerInput(now, machine) : null;
  const automatic = read.settings().general.workerSlots === null;

  return {
    project: { name: project.name, baseBranch: project.baseBranch, mergePolicy: project.mergePolicy, gates: project.config.gates },
    ...(reader === 'lead' && {
      roles: mine.map(role => ({
        name: role.name,
        title: role.title,
        ...compact({ onlyReports: role.access === 'read' || null }),
        accounts: role.bindings.flatMap(({ accountId }) => names.get(accountId) ?? []),
        ...compact(some('models', modelLines(read, role), MAX_LIST, line => line)),
        ...compact({ efforts: efforts.get(role.name) }),
      })),
      ...([...efforts.values()].some(lines => lines.length > 0) && { aboutEfforts: EFFORT_HINT }),
    }),
    tasks: [...shownFinished, ...open.slice(0, MAX_OPEN)].map(task => taskLine(read, task, now, reader)),
    ...(open.length > MAX_OPEN && { openTasksLeftOut: open.length - MAX_OPEN }),
    ...(finished.length > shownFinished.length && { olderFinishedTasksLeftOut: finished.length - shownFinished.length }),
    ...some('holds', read.activeHolds({ projectId }, now), MAX_LIST, ({ taskId, kind, reason, expiresAt }) =>
      compact({ taskId: taskId ?? 'all tasks', kind, reason, until: expiresAt === null ? null : clockTime(expiresAt, now) }),
    ),
    ...some('questions', read.openQuestions({ projectId }), MAX_LIST, question => {
      const { id, audience, askedRole, askedBy, context, body, options, taskIds } = need(read.questionView(question.id), 'question');
      return compact({ id, audience: askedRole === null ? audience : roleAddress(askedRole), askedBy: askedBy === 'lead' && reader === 'lead' ? 'you' : askedBy, context, body: cut(body, LONG), options: letteredOptions(options), holds: taskIds });
    }),
    running: sessions.map(({ taskId, accountId }) => compact({ taskId, account: names.get(accountId) })),
    ...(scheduling && { workerSlotsInUse: `${scheduling.slots.worker.inUse} of ${scheduling.slots.worker.total}${automatic ? ', automatic' : ''}` }),
    ...(scheduling && compact({ computers: computersOf(read, projectId, scheduling.machines) })),
    accounts: accounts.map(account => accountLine(account, scheduling?.accounts.get(account.id) ?? null, now)),
  };
};

export const taskAnswer = (read: Reader, taskId: Id, now: Ms, reader: AgentRole = 'lead'): Record<string, unknown> => {
  const { task, brief, acceptance, baseSha, submissionSummary, report, handoff, gateRuns, questions, messages: all } = need(read.taskDetail(taskId), 'task');
  // The owner can still change these, so no agent may act on what they say now. Its worker gets them with its next turn.
  const messages = all.filter(({ isEditable }) => !isEditable);
  const runs = gateRuns.filter(run => run.sha === task.headSha);
  const gates = task.state === 'review' && task.headSha !== null ? need(read.project(task.projectId), 'project').config.gates : [];
  const lastMessages = messages.slice(-MAX_MESSAGES);
  return {
    ...taskLine(read, task, now, reader),
    title: task.title,
    brief,
    acceptance,
    ...compact({ branch: task.branch, baseSha, flags: task.flags.map(({ kind, path }) => `${kind}: ${path}`) }),
    gateRuns: runs.map(({ gate, status, exitCode }) => compact({ gate, status, exitCode })),
    ...compact({
      gatesNotRunYet: gates.filter(name => !runs.some(({ gate, status }) => gate === name && status !== 'aborted')),
      // A claim, not evidence.
      submissionByWorker: submissionSummary,
      report,
      handoff: handoff && { ...handoff, at: clockTime(handoff.at, now), commits: handoff.commits.map(({ sha, subject }) => `${sha.slice(0, 12)} ${cut(subject, SHORT)}`) },
      questions: questions.map(question => compact({ id: question.id, audience: question.askedRole === null ? question.audience : roleAddress(question.askedRole), body: cut(question.body, LONG), answer: question.answer && cut(question.answer, LONG) })),
      // A message of only a picture would look empty, and the Manager judges the result against what was asked.
      messages: lastMessages.map(({ sender, recipient, body, pictures }) => ({ from: sender, to: recipient, body: [cut(body, LONG), pictures && '(with pictures)'].filter(Boolean).join(' ') })),
    }),
    ...(messages.length > lastMessages.length && { olderMessagesLeftOut: messages.length - lastMessages.length }),
  };
};

/** `since`: as it was asked for. */
export const diffAnswer = ({ baseSha, headSha, files, patch, nextCursor, flags }: DiffPage & { flags: ReviewFlag[] }, since?: Sha): Record<string, unknown> => ({
  headSha,
  baseSha,
  ...some('files', files, MAX_FILES, ({ path, status, oldPath, added, removed }) => compact({ path, status, oldPath, added: added ?? 'binary', removed })),
  flags: flags.map(({ kind, path }) => `${kind}: ${path}`),
  patch,
  nextCursor,
  ...compact({
    note: [
      ...(since !== undefined && since !== baseSha ? ['This is the whole diff: it can not be shown from the commit in "since".'] : []),
      ...(nextCursor !== null ? ['There is more. Call get_diff again with this cursor and otherwise the same input before you decide.'] : []),
    ].join(' '),
  }),
});

const NOTHING_FITS = 'No path, symbol or heading has these words.';
const NOT_INSIDE = 'It does not search inside the text of files.';

/** From the folder the agent works in, with what it has changed there. The text itself says that it is no instruction. */
export const codeAnswer = ({ text, files, mentioned }: Explored): Record<string, unknown> =>
  files.length + mentioned.length === 0 ? { files: [], note: `${NOTHING_FITS} ${NOT_INSIDE}` } : { found: text };

/** For an agent whose folder is on another computer. The line of each match comes first. A worker's own changes aren't in the index, and it has to know that. */
export const searchAnswer = (hits: ProjectSearchHit[], isWorker: boolean): Record<string, unknown> => ({
  files: hits.map(({ path, matches }) => compact({ path, matches: matches.map(({ text, line }) => `${line}: ${cut(text, SHORT)}`) })),
  ...(hits.length === 0 && { note: `${NOTHING_FITS}${isWorker ? ' Your own changes are not in this index.' : ''} ${NOT_INSIDE}` }),
});

export const notesAnswer = ({ notes, total }: { notes: Note[]; total: number }): Record<string, unknown> => ({
  notes: notes.map(({ id, projectId, text, author, pinned, updatedAt, isOutdated }) =>
    compact({ id, text, by: author.by === 'owner' ? 'the owner' : author.role, taskId: author.by === 'agent' ? author.taskId : null, date: dateOf(updatedAt), pinned: pinned || null, forAllProjects: projectId === null || null, itsFilesChangedSince: isOutdated || null }),
  ),
  ...(total > notes.length && { notesLeftOut: total - notes.length }),
  ...(total === 0 && { note: 'No note has any of these words.' }),
});
