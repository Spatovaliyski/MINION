import {
  adviserSlots,
  MAX_START_FAILURES,
  QUOTA_STALE_MS,
  QUOTA_STOP_PCT,
  readingApplies,
  THIS_COMPUTER,
  windowCovers,
  type AccountState,
  type AwayReason,
  type Candidate,
  type HelperState,
  type HoldKind,
  type Id,
  type Ms,
  type ProjectPlace,
  type Schedule,
  type ScheduleResult,
  type SchedulerInput,
  type WaitReason,
} from '@orc/contracts';
import { clockTime } from './format.ts';
import { clip, oneLine } from './quote.ts';

/** The first time worth looking again. One that is already over would only cause a tight loop. */
const earliest = (reasons: readonly WaitReason[], now: Ms): Ms | null => {
  const times = reasons.flatMap(reason => (reason.until !== null && reason.until > now ? [reason.until] : []));
  return times.length === 0 ? null : Math.min(...times);
};

/**
 * Why one candidate can't use one account. `short`: worth waiting for when the conversation is
 * on this account, because moving to another one would lose it.
 */
interface Block {
  reason: WaitReason;
  short: boolean;
}

const quotaBlock = (accountId: Id, account: AccountState, model: string | null, input: SchedulerInput): Block | null => {
  const { now } = input;
  const full = account.readings
    .filter(reading => (reading.usedPct ?? 0) >= QUOTA_STOP_PCT && windowCovers(reading, model) && readingApplies(reading, now))
    // Without a reset time, a reading counts until it is stale. That keeps an idle account from
    // waiting forever for a reset nobody announces.
    .map(reading => ({ reading, ends: reading.resetsAt ?? reading.observedAt + QUOTA_STALE_MS + 1 }));
  const [first, ...rest] = full;
  if (!first) return null;
  // Every full window has to end, so the last one decides.
  const last = rest.reduce((a, b) => (b.ends > a.ends ? b : a), first);
  const pct = Math.floor(last.reading.usedPct ?? 0);
  const what = last.reading.model === null ? '' : ` for ${last.reading.model}`;
  const when = last.reading.resetsAt === null ? 'reset time unknown' : `resets ${clockTime(last.ends, now)}`;
  return {
    reason: { code: 'quota', text: `${account.alias} at ${pct}%${what}, ${when}`, until: last.ends, accountId },
    // An unknown reset has an `until` too, but only as the moment to look again.
    short: full.every(({ reading }) => reading.resetsAt !== null) && last.ends - now <= input.sessionAffinityMs,
  };
};

const MAX_REASON = 200;

/**
 * The start failures that count for work with this model. Unlike in a quota window, no model here
 * means the provider's own choice and not every model: a default that doesn't work says nothing
 * about a model that somebody picked.
 */
const startBlock = (account: AccountState, model: string | null): AccountState['blocked'][number] | undefined =>
  account.blocked.find(block => (block.model === null ? model === null : windowCovers({ model: block.model.toLowerCase() }, model)));

/** Everything that keeps this candidate off this account. Empty means it can start. `workers`: those it runs already. */
const accountBlocks = (
  candidate: Candidate,
  { accountId, model }: Candidate['bindings'][number],
  account: AccountState,
  workers: number,
  input: SchedulerInput,
): Block[] => {
  const { alias } = account;
  const { now } = input;
  const block = (code: WaitReason['code'], text: string, until: Ms | null = null): Block => ({
    reason: { code, text, until, accountId },
    short: until !== null && until - now <= input.sessionAffinityMs,
  });
  if (!account.enabled) return [block('account_disabled', `${alias} is paused`)];
  if (!account.signedIn) return [block('signed_out', `${alias} is signed out`)];
  const blocks: Block[] = [];
  if (candidate.access === 'write' && !candidate.fullAccess && !account.canWrite) {
    blocks.push(block('sandbox', `${alias} can't change files until its sandbox is set up`));
  }
  const failed = startBlock(account, model);
  if (failed) {
    const work = failed.model === null ? 'Work' : `Work with ${failed.model}`;
    const why = clip(oneLine(failed.reason), MAX_REASON).replace(/[.\s]+$/, '');
    blocks.push(block('start_failures', `${work} on ${alias} failed to start ${MAX_START_FAILURES} times: ${why}. Check the account to try again`));
  }
  const { budgetBlockedUntil, limitedUntil } = account;
  if (budgetBlockedUntil !== null && budgetBlockedUntil > now) {
    blocks.push(block('budget', `${alias} has used its monthly budget, starts again ${clockTime(budgetBlockedUntil, now)}`, budgetBlockedUntil));
  }
  if (limitedUntil !== null && limitedUntil > now) {
    blocks.push(block('limit', `${alias} reached its limit, next try ${clockTime(limitedUntil, now)}`, limitedUntil));
  }
  const quota = quotaBlock(accountId, account, model, input);
  if (quota) blocks.push(quota);
  // Only workers fill an account up. A turn without a task comes on top, so the owner always gets an answer.
  if (candidate.lane === 'worker' && workers >= account.maxParallel) blocks.push({ ...block('account_busy', `${alias} is busy`), short: true });
  return blocks;
};

/** One line per account is enough: whatever ends last decides. Being busy matters only when nothing else does. */
const decisive = (blocks: readonly Block[]): WaitReason[] => {
  const reasons = blocks.map(block => block.reason);
  const lasting = reasons.filter(reason => reason.code !== 'account_busy');
  const [first, ...rest] = lasting.length > 0 ? lasting : reasons;
  if (!first) return [];
  return [rest.reduce((a, b) => ((b.until ?? Infinity) > (a.until ?? Infinity) ? b : a), first)];
};

/** `accounts`: those of the computer that the work would run on. */
const chooseAccount = (
  candidate: Candidate,
  accounts: SchedulerInput['accounts'],
  workers: ReadonlyMap<Id, number>,
  input: SchedulerInput,
): { accountId: Id } | { reasons: WaitReason[] } => {
  const options = [...candidate.bindings]
    .sort((a, b) => a.rank - b.rank)
    .flatMap(binding => {
      const { accountId } = binding;
      const account = accounts.get(accountId);
      return account
        ? [{ accountId, blocks: accountBlocks(candidate, binding, account, workers.get(accountId) ?? account.running, input) }]
        : [];
    });
  if (options.length === 0) {
    return { reasons: [{ code: 'no_binding', text: 'No account is assigned to this role', until: null }] };
  }
  // An account the owner has taken off the role isn't used again, not even for an open session.
  const bound = options.find(option => option.accountId === candidate.boundAccountId);
  if (bound) {
    if (bound.blocks.length === 0) return { accountId: bound.accountId };
    if (bound.blocks.every(block => block.short)) return { reasons: decisive(bound.blocks) };
  }
  const free = options.find(option => option.blocks.length === 0);
  return free ? { accountId: free.accountId } : { reasons: options.flatMap(option => decisive(option.blocks)) };
};

/** What a helper lends, as far as this task needs it. */
const lendsFor = ({ kind, role, access, fullAccess }: Candidate, { mode, reports, roles, full }: HelperState['offer']): boolean =>
  mode === 'custom' && (kind === 'report' ? reports : kind === 'change' && role !== undefined && roles.includes(role)) && (full || !fullAccess || access !== 'write');

/** Commits nobody has approved are programs of whoever made them: they run with their makers, and elsewhere only where the owner of that computer said so. */
const takesCommits = ({ makers = [] }: Candidate, id: Id, { foreign }: HelperState['offer']): boolean => foreign || makers.every(maker => maker === id);

/** An account that is signed in here may not be there, so what is missing names the computer. */
const reasonsThere = (reasons: WaitReason[], machineId: Id, { name }: HelperState): WaitReason[] => {
  const usable = reasons.filter(({ code }) => code !== 'signed_out' && code !== 'no_binding');
  if (usable.length > 0) return usable.map(reason => ({ ...reason, machineId }));
  return [{ code: 'machine_account', text: `No account of this role is signed in on ${name}`, until: null, machineId }];
};

const AWAY: Record<AwayReason, string> = {
  offline: 'is not connected',
  version: 'has another version of MINION',
  checks: 'takes only checks',
  off: 'takes no work now',
};
/** So that a project with many helpers doesn't fill the page. */
const MAX_NAMED = 3;

/** Why this helper can't start the task now. What is wrong with its accounts is not in here. To be read after its name. */
const whyNotThere = (candidate: Candidate, id: Id, { machines, away, projects }: SchedulerInput): string => {
  const { kind, role = '', roleTitle = role, projectId } = candidate;
  if (!projects.get(projectId)?.helpers?.includes(id)) return 'does not work for this project';
  const offer = machines?.get(id)?.offer;
  if (!offer) return AWAY[away?.get(id)?.why ?? 'offline'];
  if (offer.mode !== 'custom') return AWAY[offer.mode];
  if (kind === 'report' && !offer.reports) return 'takes no reports';
  if (kind === 'change' && !offer.roles.includes(role)) return `takes no changes by ${roleTitle}`;
  if (!lendsFor(candidate, offer)) return 'takes no work with full access';
  if (!takesCommits(candidate, id, offer)) return 'takes no unapproved work of other computers';
  return 'is busy';
};
const nameOf = (id: Id, { machines, away }: SchedulerInput): string => machines?.get(id)?.name ?? away?.get(id)?.name ?? 'a linked computer';
const waitsForIt = (candidate: Candidate, id: Id, input: SchedulerInput): string => `Waits for ${nameOf(id, input)}: it ${whyNotThere(candidate, id, input)}`;

/** Where a task was chosen to run: by itself, or else by its project. */
const choiceOf = ({ lane, projectId, runsOn }: Candidate, { projects }: SchedulerInput): ProjectPlace | Id => (lane === 'worker' ? (runsOn ?? projects.get(projectId)?.runsOn) : undefined) ?? 'auto';
/** Nobody can go on with it elsewhere: its conversation or its folder is here. A choice that was made since then is for other tasks. */
const hasBegunHere = ({ kind, machineId, makers = [], boundAccountId }: Candidate): boolean =>
  machineId === undefined && makers.length === 0 && (kind === undefined || boundAccountId !== null);

/** In a project that runs only on helpers. */
const waitsForAny = (candidate: Candidate, input: SchedulerInput): WaitReason => {
  const helpers = input.projects.get(candidate.projectId)?.helpers ?? [];
  const [only, ...others] = helpers;
  const reason = { code: 'machine_choice' as const, until: null };
  if (only === undefined) return { ...reason, text: 'Waits for a linked computer: this project runs only on those, and none works for it. The project settings say where agents work' };
  if (others.length === 0) return { ...reason, text: waitsForIt(candidate, only, input), machineId: only };
  const named = helpers.slice(0, MAX_NAMED).map(id => `${nameOf(id, input)} ${whyNotThere(candidate, id, input)}`);
  const more = helpers.length > named.length ? [`${helpers.length - named.length} more can't take it either`] : [];
  return { ...reason, text: `Waits for a linked computer: ${[...named, ...more].join(', ')}` };
};

/** Of a task that can't run here, when no helper that is there may have it. */
const nowhere = (candidate: Candidate, input: SchedulerInput): WaitReason => {
  const { machineId, makers = [] } = candidate;
  const choice = choiceOf(candidate, input);
  const isForOne = choice !== 'auto' && choice !== THIS_COMPUTER && choice !== 'helpers';
  if (machineId !== undefined) return { code: 'machine_offline', text: waitsForIt(candidate, machineId, input), until: null, machineId };
  if (makers.length > 0) {
    const text = isForOne
      ? `${waitsForIt(candidate, choice, input)}. Nobody has approved its commits yet, so it goes on here only when the owner lets it`
      : 'Made on another computer and not approved yet. Waits for a computer that may go on with it, or until the owner lets it go on here';
    return { code: 'machine_lost', text, until: null, ...(makers[0] !== undefined && { machineId: makers[0] }) };
  }
  return isForOne ? { code: 'machine_choice', text: waitsForIt(candidate, choice, input), until: null, machineId: choice } : waitsForAny(candidate, input);
};

/** Somewhere a candidate could run: here, or on the helper `machineId`. */
interface Place {
  machineId?: Id;
  accounts: SchedulerInput['accounts'];
  /** What stops everything there. */
  stop: WaitReason[];
  free: number;
  isFull: boolean;
  fullText: string;
  explain(reasons: WaitReason[]): WaitReason[];
}

const quoteTitles = (deps: Candidate['unmergedDeps']): string => {
  const shown = deps.slice(0, 3).map(dep => `"${dep.title}"${dep.backlog ? ' (in the backlog)' : ''}`);
  return deps.length > shown.length ? `${shown.join(', ')} and ${deps.length - shown.length} more` : shown.join(', ');
};

const HOLD_TEXT: Record<HoldKind, string> = {
  owner_question: 'Waits for your answer',
  lead_question: "Waits for the Manager's answer",
  owner_testing: 'You are testing',
  owner_paused: 'Paused by you',
  base_blocked: 'Uncommitted changes in your checkout are in the way',
};

/** Reasons that lie in the work itself. While there are any, accounts and slots don't matter. */
const ownReasons = (candidate: Candidate, now: Ms): WaitReason[] => {
  // Nothing else matters about a task that nobody wants done yet.
  if (candidate.backlog) return [{ code: 'backlog', text: 'In the backlog', until: null }];
  const reasons: WaitReason[] = [];
  if (candidate.isOff) reasons.push({ code: 'role_off', text: 'You have switched this role off', until: null });
  if (candidate.pausedReason !== null) reasons.push({ code: 'lead_paused', text: candidate.pausedReason, until: null });
  if (candidate.lane === 'worker') {
    for (const hold of candidate.holds) {
      if (hold.expiresAt !== null && hold.expiresAt <= now) continue;
      reasons.push({ code: 'held', text: hold.reason.trim() || HOLD_TEXT[hold.kind], until: hold.expiresAt, holdId: hold.id });
    }
    const cancelled = candidate.unmergedDeps.filter(dep => dep.state === 'cancelled');
    const open = candidate.unmergedDeps.filter(dep => dep.state !== 'cancelled');
    if (cancelled.length > 0) {
      reasons.push({
        code: 'dependency_cancelled',
        text: `Depends on ${quoteTitles(cancelled)}, which was cancelled`,
        until: null,
        taskIds: cancelled.map(dep => dep.id),
      });
    }
    if (open.length > 0) {
      reasons.push({ code: 'dependency', text: `Waits for ${quoteTitles(open)}`, until: null, taskIds: open.map(dep => dep.id) });
    }
  }
  const { notBefore } = candidate;
  if (notBefore !== null && notBefore.at > now) {
    const text =
      notBefore.why === 'backoff'
        ? `The provider is overloaded, next try ${clockTime(notBefore.at, now)}`
        : 'Collecting messages for a moment';
    reasons.push({ code: notBefore.why, text, until: notBefore.at });
  }
  return reasons;
};

const SLOTS_TEXT: Record<Candidate['lane'], string> = {
  lead: 'Managers of other projects are at work',
  role: 'Managers or other roles are talking',
  direct: 'Agents of other projects are at work',
  worker: 'All worker slots are in use',
};

/** Roles use the slots of the Managers, so "other projects" alone could be untrue. */
const slotsText = (lane: Candidate['lane'], advisers: number): string =>
  lane === 'lead' && advisers > 0 ? 'Managers of other projects or other roles are at work' : SLOTS_TEXT[lane];

const byAge = (a: Candidate, b: Candidate): number => a.createdAt - b.createdAt;
const byId = (a: Candidate, b: Candidate): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const byPriorityAndAge = (a: Candidate, b: Candidate): number => b.priority - a.priority || byAge(a, b) || byId(a, b);

/**
 * The next worker to look at: from the project that uses the fewest slots at this moment, then from
 * the one whose next task is older, then from the one that got its last slot earlier in this pass.
 * Priorities don't count here: with a single slot every project uses none whenever it is free, so
 * one with urgent work would always win. The age is that of the next task and not of the project's
 * oldest: a task that its own project keeps putting off would win every time for the others.
 * Takes it out of `queues`, which are sorted.
 */
const takeFairest = (queues: Candidate[][], slotsUsed: ReadonlyMap<Id, number>, servedAt: ReadonlyMap<Id, number>): Candidate | undefined => {
  const compare = (a: Candidate, b: Candidate): number =>
    (slotsUsed.get(a.projectId) ?? 0) - (slotsUsed.get(b.projectId) ?? 0) ||
    byAge(a, b) ||
    (servedAt.get(a.projectId) ?? 0) - (servedAt.get(b.projectId) ?? 0) ||
    byId(a, b);
  let best: Candidate[] | undefined;
  for (const queue of queues) {
    const [next] = queue;
    const [current] = best ?? [];
    if (next && (!current || compare(next, current) < 0)) best = queue;
  }
  return best?.shift();
};

/** `until`: the earliest of everywhere it could run, so it can be sooner than what the shown reasons say. */
type Decision = { accountId: Id; machineId?: Id } | { reasons: WaitReason[]; until: Ms | null };

const toResult = ({ lane, id }: Candidate, decision: Decision): ScheduleResult =>
  'reasons' in decision ? { kind: 'wait', lane, id, ...decision } : { kind: 'run', lane, id, ...decision };

/**
 * Results come in the order of the candidates. Throws when a candidate's project is missing from
 * `projects`: guessing would either stop that project silently or lift its turn cap.
 */
export const schedule: Schedule = input => {
  const { now } = input;
  /** Per account and per project. Both grow with each worker this pass starts. */
  const workers = new Map([...input.accounts].map(([id, account]) => [id, account.running]));
  const slotsUsed = new Map([...input.projects].map(([id, project]) => [id, project.workersRunning]));
  const turnsLeft = new Map([...input.projects].map(([id, project]) => [id, project.turnsLeft]));
  const { lead, worker } = input.slots;
  const free = {
    lead: lead.total - lead.inUse,
    role: adviserSlots(lead.total) - lead.advisers,
    worker: worker.total - worker.inUse,
  };
  /** Of each helper. Also goes down with each worker this pass starts there. */
  const freeThere = new Map([...(input.machines ?? [])].map(([id, { offer }]) => [id, offer.free]));
  /**
   * A conversation with a role borrows a slot of the Managers, so it needs one of both kinds. An agent that
   * works without a team has the place of the Manager.
   */
  const lanesOf = (lane: Candidate['lane']): (keyof typeof free)[] => (lane === 'role' ? ['role', 'lead'] : lane === 'direct' ? ['lead'] : [lane]);
  const started = new Set<string>();
  /** Per project, how many turns this pass had started when it got its last worker slot. */
  const servedAt = new Map<Id, number>();

  /**
   * The helpers that may run this task, the one with the most room first. A task with a conversation or a folder on one
   * computer stays with it: nobody else has what it did there.
   */
  const helpersFor = (candidate: Candidate): [Id, HelperState][] => {
    const { kind, machineId, makers = [], projectId } = candidate;
    if (candidate.lane !== 'worker' || kind === undefined || hasBegunHere(candidate)) return [];
    const shared = input.projects.get(projectId)?.helpers ?? [];
    const choice = choiceOf(candidate, input);
    /** What is on a computer already stays there, whatever was chosen since. */
    const isChosen = (id: Id): boolean => {
      if (machineId !== undefined) return machineId === id;
      if (choice === THIS_COMPUTER) return makers.includes(id);
      return choice === 'auto' || choice === 'helpers' || choice === id;
    };
    return [...(input.machines ?? [])]
      .filter(
        ([id, { offer }]) => isChosen(id) && shared.includes(id) && lendsFor(candidate, offer) && takesCommits(candidate, id, offer),
      )
      .sort(([a], [b]) => (freeThere.get(b) ?? 0) - (freeThere.get(a) ?? 0) || (a < b ? -1 : a > b ? 1 : 0));
  };

  /** As far as nobody chose, the work spreads: the computer with the most free slots comes first, and of equals this one. */
  const placesOf = (candidate: Candidate): Place[] => {
    const { lane, machineId, makers = [] } = candidate;
    const choice = choiceOf(candidate, input);
    const here: Place = {
      accounts: input.accounts,
      stop: input.resourceBlock ? [input.resourceBlock] : [],
      free: free[lane === 'direct' ? 'lead' : lane],
      isFull: lanesOf(lane).some(name => free[name] <= 0),
      fullText: slotsText(lane, lead.advisers),
      explain: reasons => reasons,
    };
    const there = helpersFor(candidate).map(([id, helper]): Place => ({
      machineId: id,
      accounts: helper.accounts,
      stop: [],
      free: freeThere.get(id) ?? 0,
      isFull: (freeThere.get(id) ?? 0) <= 0,
      fullText: choice === 'auto' || choice === THIS_COMPUTER ? `${helper.name} is busy` : `Waits for ${helper.name}: it is busy`,
      explain: reasons => reasonsThere(reasons, id, helper),
    }));
    if (machineId !== undefined || makers.length > 0) return there;
    if (choice === THIS_COMPUTER || hasBegunHere(candidate)) return [here];
    if (choice !== 'auto') return there;
    const freer = there.filter(place => place.free > here.free);
    return [...freer, here, ...there.slice(freer.length)];
  };

  const decide = (candidate: Candidate): Decision => {
    const { lane, projectId } = candidate;
    const project = input.projects.get(projectId);
    if (!project) throw new Error(`Project ${projectId} is missing from the scheduler input`);
    const wait = (reasons: WaitReason[], everywhere = reasons): Decision => ({ reasons, until: earliest(everywhere, now) });
    if (project.block) return wait([project.block]);

    const own = ownReasons(candidate, now);
    if (own.length > 0) return wait(own);

    const shared: WaitReason[] = [];
    // The cap is against agents that wake each other, and only the owner wakes this one.
    const isCapped = lane !== 'direct';
    const turns = turnsLeft.get(projectId) ?? 0;
    if (isCapped && turns <= 0) {
      const again = project.capResetsAt !== null && project.capResetsAt > now ? project.capResetsAt : null;
      const when = again === null ? '' : `, next turn ${clockTime(again, now)}`;
      shared.push({ code: 'turn_cap', text: `This project has used its turns for this hour${when}`, until: again });
    }
    // One lead turn per project and one turn per task, even if the caller lists one twice.
    const key = lane === 'lead' ? `lead:${projectId}` : candidate.id;
    const isTwice = started.has(key);
    const waits: WaitReason[][] = [];
    /** What the owner sees: how it is here, wherever it could run as well. */
    let shown: WaitReason[] | undefined;
    for (const { machineId, accounts, stop, isFull, fullText, explain } of placesOf(candidate)) {
      const there = machineId !== undefined && { machineId };
      const reasons = [...stop, ...shared];
      const choice = chooseAccount(candidate, accounts, workers, input);
      if ('reasons' in choice) reasons.push(...explain(choice.reasons));
      else if (isFull || isTwice) reasons.push({ code: 'slots', text: fullText, until: null, ...there });
      if ('reasons' in choice || reasons.length > 0) {
        waits.push(reasons);
        if (machineId === undefined) shown = reasons;
        continue;
      }

      started.add(key);
      if (machineId === undefined) for (const name of lanesOf(lane)) free[name]--;
      else freeThere.set(machineId, (freeThere.get(machineId) ?? 0) - 1);
      if (isCapped) turnsLeft.set(projectId, turns - 1);
      if (lane === 'worker') {
        workers.set(choice.accountId, (workers.get(choice.accountId) ?? 0) + 1);
        slotsUsed.set(projectId, (slotsUsed.get(projectId) ?? 0) + 1);
        servedAt.set(projectId, started.size);
      }
      return { ...choice, ...there };
    }
    if (!waits[0]) return wait([...shared, nowhere(candidate, input)]);
    const isForAny = choiceOf(candidate, input) === 'helpers' && candidate.machineId === undefined && !candidate.makers?.length;
    if (isForAny && !hasBegunHere(candidate) && waits.flat().every(({ code }) => code === 'slots')) return wait([{ ...waitsForAny(candidate, input), code: 'slots' }]);
    return wait(shown ?? waits[0], waits.flat());
  };

  const results = new Map<Candidate, ScheduleResult>();
  const settle = (candidate: Candidate): void => void results.set(candidate, toResult(candidate, decide(candidate)));
  // A copy of each, so that one listed twice still gets two answers.
  const candidates = input.candidates.map(candidate => ({ ...candidate }));
  const inOrder = [...candidates].sort(byPriorityAndAge);

  // Leads first: the last turn of the hour is worth more in the hands of the one who plans. An agent without a team counts as one.
  for (const candidate of inOrder) if (candidate.lane === 'lead' || candidate.lane === 'direct') settle(candidate);
  // Then the roles somebody wrote to: that costs one turn and no worker slot, and a person may be waiting.
  for (const candidate of inOrder) if (candidate.lane === 'role') settle(candidate);
  const queues = [...Map.groupBy(inOrder.filter(candidate => candidate.lane === 'worker'), candidate => candidate.projectId).values()];
  for (let next = takeFairest(queues, slotsUsed, servedAt); next; next = takeFairest(queues, slotsUsed, servedAt)) settle(next);
  return candidates.map(candidate => results.get(candidate) as ScheduleResult);
};
