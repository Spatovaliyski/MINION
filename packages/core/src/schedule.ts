import {
  adviserSlots,
  MAX_START_FAILURES,
  QUOTA_STALE_MS,
  QUOTA_STOP_PCT,
  readingApplies,
  windowCovers,
  type AccountState,
  type Candidate,
  type HoldKind,
  type Id,
  type Ms,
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

const chooseAccount = (
  candidate: Candidate,
  workers: ReadonlyMap<Id, number>,
  input: SchedulerInput,
): { accountId: Id } | { reasons: WaitReason[] } => {
  const options = [...candidate.bindings]
    .sort((a, b) => a.rank - b.rank)
    .flatMap(binding => {
      const { accountId } = binding;
      const account = input.accounts.get(accountId);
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

const quoteTitles = (deps: Candidate['unmergedDeps']): string => {
  const shown = deps.slice(0, 3).map(dep => `"${dep.title}"`);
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

const toResult = ({ lane, id }: Candidate, decision: WaitReason[] | Id, now: Ms): ScheduleResult =>
  typeof decision === 'string'
    ? { kind: 'run', lane, id, accountId: decision }
    : { kind: 'wait', lane, id, reasons: decision, until: earliest(decision, now) };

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
  /**
   * A conversation with a role borrows a slot of the Managers, so it needs one of both kinds. An agent that
   * works without a team has the place of the Manager.
   */
  const lanesOf = (lane: Candidate['lane']): (keyof typeof free)[] => (lane === 'role' ? ['role', 'lead'] : lane === 'direct' ? ['lead'] : [lane]);
  const started = new Set<string>();
  /** Per project, how many turns this pass had started when it got its last worker slot. */
  const servedAt = new Map<Id, number>();

  const decide = (candidate: Candidate): WaitReason[] | Id => {
    const { lane, projectId } = candidate;
    const project = input.projects.get(projectId);
    if (!project) throw new Error(`Project ${projectId} is missing from the scheduler input`);

    const own = ownReasons(candidate, now);
    if (own.length > 0) return own;

    const shared: WaitReason[] = [];
    if (input.resourceBlock) shared.push(input.resourceBlock);
    // The cap is against agents that wake each other, and only the owner wakes this one.
    const isCapped = lane !== 'direct';
    const turns = turnsLeft.get(projectId) ?? 0;
    if (isCapped && turns <= 0) {
      const again = project.capResetsAt !== null && project.capResetsAt > now ? project.capResetsAt : null;
      const when = again === null ? '' : `, next turn ${clockTime(again, now)}`;
      shared.push({ code: 'turn_cap', text: `This project has used its turns for this hour${when}`, until: again });
    }
    const choice = chooseAccount(candidate, workers, input);
    if ('reasons' in choice) return [...shared, ...choice.reasons];

    // One lead turn per project and one turn per task, even if the caller lists one twice.
    const key = lane === 'lead' ? `lead:${projectId}` : candidate.id;
    if (lanesOf(lane).some(name => free[name] <= 0) || started.has(key)) shared.push({ code: 'slots', text: slotsText(lane, lead.advisers), until: null });
    if (shared.length > 0) return shared;

    started.add(key);
    for (const name of lanesOf(lane)) free[name]--;
    if (isCapped) turnsLeft.set(projectId, turns - 1);
    if (lane === 'worker') {
      workers.set(choice.accountId, (workers.get(choice.accountId) ?? 0) + 1);
      slotsUsed.set(projectId, (slotsUsed.get(projectId) ?? 0) + 1);
      servedAt.set(projectId, started.size);
    }
    return choice.accountId;
  };

  const results = new Map<Candidate, ScheduleResult>();
  const settle = (candidate: Candidate): void => void results.set(candidate, toResult(candidate, decide(candidate), now));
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
