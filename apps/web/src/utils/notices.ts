import { LEAD_ROLE, type AccountView, type DesktopNotice, type HandoverView, type Id, type Note, type TaskView, type WaitCode, type WaitReason } from '@orc/contracts';
import type { TFunction } from 'i18next';
import { attentionList, type Attention } from './attention';
import type { OverviewData } from './liveViews';
import { paths } from './paths';
import { standstills, type StandstillCause } from './standstill';

/** Those of `attentionList` that the owner didn't bring about, and what only a notification tells of. */
export type NoticeKind = Exclude<Attention['kind'], 'machine' | 'declined'> | 'account' | 'blocked' | 'quota' | 'resources' | 'goal' | `still_${StandstillCause}`;

/** Something the owner is told of once. */
export interface Notice {
  key: string;
  kind: NoticeKind;
  projectId: Id | null;
  /** The address that shows it. */
  to: string;
  /** The same key can come again once this is over, such as a task that stops a second time. */
  recurs: boolean;
}

const RECURRING: ReadonlySet<NoticeKind> = new Set(['task', 'stuck', 'left', 'main', 'close', 'lead', 'role', 'account', 'blocked']);
/** These are not in the "Needs you" panel. */
const NOT_LISTED: ReadonlySet<NoticeKind> = new Set(['account', 'blocked', 'quota', 'resources', 'goal', 'still_you', 'still_limit', 'still_space', 'still_paused', 'still_other']);
// Providers name the reset of a limit a few seconds earlier or later each time.
const HALF_HOUR = 30 * 60_000;
const DAY = 24 * 60 * 60_000;
/** As far apart as two namings of one reset can be. */
const SAME_RESET = 60_000;
/** Waits for an account's limit: a full quota window, a turn the provider refused, a used-up monthly budget. */
const LIMITS: ReadonlySet<WaitCode> = new Set(['quota', 'limit', 'budget']);

const notice = (key: string, kind: NoticeKind, projectId: Id | null, to: string): Notice => ({ key, kind, projectId, to, recurs: RECURRING.has(kind) });

/** Where the owner deals with it. `pointed` marks a card of the "Needs you" panel, for who wants that one. */
export const addressOf = (item: Exclude<Attention, { kind: 'machine' | 'declined' }>, pointed?: string): string => {
  switch (item.kind) {
    case 'task':
    case 'stuck':
    case 'left':
    case 'close':
      return paths.task(item.task.projectId, item.task.id);
    case 'lead':
      return paths.role(item.project.id, LEAD_ROLE);
    case 'role':
      return paths.role(item.project.id, item.role);
    case 'note':
      return paths.notes(item.note.projectId);
    case 'main':
      // One that is only offered has no page here yet.
      return paths.needsYou(item.need.kind === 'proposal' ? paths.linkedSettings : paths.lead(item.need.projectId), pointed);
    default:
      return paths.needsYou(paths.lead(item.projectId!), pointed);
  }
};

/**
 * Which outage a wait for a limit belongs to. Only a named reset stays put: the provider's, or the month's
 * end for a budget. Without one, `until` is when the app looks again and moves with every try, so such a
 * wait is told once a day.
 */
const outageOf = ({ code, accountId, until }: WaitReason, accounts: readonly AccountView[], now: number): string => {
  const readings = accounts.find(({ id }) => id === accountId)?.readings ?? [];
  if (until !== null && (code === 'budget' || readings.some(({ resetsAt }) => resetsAt !== null && Math.abs(resetsAt - until) < SAME_RESET))) {
    return String(Math.round(until / HALF_HOUR));
  }
  return `day-${Math.floor(now / DAY)}`;
};

/** Work that stands still for a limit or for space. A lack of space lifts by itself or not, so it is told once a day. */
const waitingFor = (tasks: readonly TaskView[], overview: OverviewData, now: number): Notice[] => {
  const waits: WaitReason[] = [
    ...tasks.flatMap(task => task.wait),
    ...overview.projects.flatMap(project => [...project.leadWait, ...project.roleChats.flatMap(chat => chat.wait)]),
  ];
  return waits.flatMap(wait => {
    if (wait.code === 'resources') return [notice(`resources:${Math.floor(now / DAY)}`, 'resources', null, paths.computerSettings)];
    if (!LIMITS.has(wait.code)) return [];
    return [notice(`quota:${wait.accountId}:${outageOf(wait, overview.accounts, now)}`, 'quota', null, paths.accounts)];
  });
};

/** Everything there is to tell of right now, in the order of the "Needs you" panel. `now` in epoch ms. */
export const noticesOf = (overview: OverviewData, notes: readonly Note[], now: number, handovers: readonly HandoverView[] = []): Notice[] => {
  const list: Notice[] = [
    ...attentionList(overview, null, notes, handovers).flatMap(item => {
      // A declined merge and a pause the owner made are their own doing.
      if (item.kind === 'machine' || item.kind === 'declined' || (item.kind === 'hold' && item.hold.createdBy === 'owner')) return [];
      return [notice(item.key, item.kind, item.projectId, addressOf(item))];
    }),
    ...overview.accounts
      .filter(account => account.enabled)
      .flatMap(account => [
        ...(account.status === 'expired' ? [notice(`account:${account.id}`, 'account', null, paths.accounts)] : []),
        ...(account.blocked.length > 0 ? [notice(`blocked:${account.id}`, 'blocked', null, paths.accounts)] : []),
      ]),
    ...waitingFor(overview.tasks, overview, now),
    // Once for each time it stands still: any movement makes another key.
    ...standstills(overview, now).map(({ projectId, since, cause }) => notice(`still:${projectId}:${since}`, `still_${cause}`, projectId, paths.lead(projectId))),
    ...overview.projects.flatMap(({ id, doneGoalId }) => (doneGoalId === null ? [] : [notice(`goal:${doneGoalId}`, 'goal', id, paths.lead(id))])),
  ];
  // Several tasks can wait for the same limit.
  return [...new Map(list.map(item => [item.key, item])).values()];
};

/**
 * The words of one notification for all of these. It can show on a lock screen, so it says what kind of
 * thing happened and names the project, and nothing that an agent or a provider wrote.
 */
export const wordNotices = (notices: readonly [Notice, ...Notice[]], overview: OverviewData, t: TFunction): DesktopNotice => {
  const [first] = notices;
  const projects = new Set(notices.map(({ projectId }) => projectId));
  const project = projects.size === 1 ? (overview.projects.find(({ id }) => id === first.projectId)?.name ?? '') : '';
  if (notices.length === 1) return { title: t(`notices.title.${first.kind}`), body: project, tag: first.key, to: first.to };

  // Said by its name, however much else there is.
  const danger = notices.find(({ kind }) => kind === 'danger');
  if (danger) {
    const name = overview.projects.find(({ id }) => id === danger.projectId)?.name;
    const also = t('notices.also_needs', { count: notices.length - 1 });
    return { title: t('notices.title.danger'), body: [name, also].filter(Boolean).join('. '), tag: danger.key, to: danger.to };
  }

  const needs = notices.filter(({ kind }) => kind !== 'goal');
  const goals = notices.length - needs.length;
  const title = needs.length === 0 ? t('notices.goals', { count: goals }) : t('notices.needs', { count: needs.length });
  const also = needs.length > 0 && goals > 0 ? t('notices.also_goals', { count: goals }) : '';
  const listed = needs.find(({ kind }) => !NOT_LISTED.has(kind));
  // What is all dealt with in one place opens that, not the list.
  const isOnePlace = needs.every(({ to }) => to === needs[0]!.to);
  const to = listed && !isOnePlace ? paths.needsYou(listed.projectId === null ? paths.settings : paths.lead(listed.projectId)) : (needs[0] ?? first).to;
  return { title, body: [project, also].filter(Boolean).join('. '), tag: `several:${first.key}`, to };
};
