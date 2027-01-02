import { isTaskDone, type Ms, type TaskView } from '@orc/contracts';
import { fixingOf } from './fixing';
import { movementOf, movingSince, statusOf, type Movement } from './going';
import type { ProjectData } from './liveViews';
import { ownerNeed } from './ownerNeed';
import { taskLine, type Line } from './taskLine';
import { isOver, isParked, type ShownStatus } from './taskStatus';
import { taskTodo } from './todoProgress';

/** How long a finished task stays in the list before it is only counted. */
export const DONE_SHOWN_MS: Ms = 60_000;
/** More is a list to read, and the board is the better one. */
export const STEPS_SHOWN = 6;
/** Of those, how many may be finished ones. */
const DONE_SHOWN = 2;

export interface PlanStep {
  task: TaskView;
  /** `failed`: it stopped and needs the owner. */
  status: ShownStatus;
  movement: Movement | null;
  /** What happens now, or what it waits for. */
  lines: Line[];
  /** Null while it stands still. */
  since: Ms | null;
}

export interface Plan {
  /** What matters most first, and no more than fit. */
  steps: PlanStep[];
  /** How many open ones are not among them. */
  more: number;
  done: number;
  /** Without closed and cancelled ones, as in the project's own progress. */
  total: number;
  /** How many neither move nor need the owner. */
  waiting: number;
  /** The project has more tasks than these, so its own count is another one. */
  isPart: boolean;
}

/**
 * The tasks of the goal that is being worked on. Others belong to it while they are open or when they
 * ended since it began: those of the owner go on in the project too, and the count must not drop when one ends.
 */
const tasksOf = ({ project, tasks }: ProjectData): TaskView[] => {
  const ofGoal = (task: TaskView) => project.goalId !== null && task.goalId === project.goalId;
  const begin = Math.min(...tasks.filter(task => (project.goalId === null ? !isOver(task) : ofGoal(task))).map(task => task.createdAt));
  return tasks.filter(task => ofGoal(task) || !isOver(task) || task.stateSince >= begin);
};

const linesOf = (task: TaskView, movement: Movement | null, data: ProjectData, now: Ms): Line[] => {
  if (isTaskDone(task.state)) return [];
  if (!movement) return taskLine(task, ownerNeed(task, data), data, null, now);
  const fixing = fixingOf(task);
  // The step its agent names is worth more than that it works.
  if (movement === 'working' && taskTodo(task, data.sessions)?.current) return taskLine(task, null, data, null, now);
  if (fixing) return [{ key: `task.fixing.${fixing}` }];
  const gate = data.gateRuns.find(run => run.taskId === task.id && run.status === 'running')?.gate;
  return [movement !== 'working' && gate ? { key: `plan.step.${movement}_now`, values: { name: gate } } : { key: `plan.step.${movement}` }];
};

/** What nobody wants done now, or wants to see any more, is no part of the plan. The project's own progress leaves both out too. */
const isCounted = (task: TaskView): boolean => task.state !== 'closed' && task.state !== 'cancelled' && !isParked(task) && task.clearedAt === undefined;

/** What the owner has to do first, then what goes on, what has just ended, and what comes next. */
export const planOf = (data: ProjectData, now: Ms, limit = STEPS_SHOWN): Plan => {
  const all = tasksOf(data).filter(isCounted);
  const steps = all.map((task): PlanStep => {
    const need = ownerNeed(task, data);
    const movement = movementOf(task, data);
    return {
      task,
      status: need?.kind === 'failed' ? 'failed' : statusOf(task, data),
      movement,
      lines: linesOf(task, movement, data, now),
      since: movement && movingSince(task, data.gateRuns),
    };
  });

  const done = steps.filter(({ status }) => status === 'done');
  const needs = steps.filter(({ status }) => status === 'needs_you' || status === 'failed');
  const moving = steps.filter(({ movement }) => movement !== null);
  const waiting = steps.filter(step => step.movement === null && !done.includes(step) && !needs.includes(step));
  // What waits only for its turn is nearer to its end than what nobody has begun. Then as the scheduler takes them.
  const isBegun = ({ task }: PlanStep) => Number(task.state !== 'ready');
  waiting.sort((a, b) => isBegun(b) - isBegun(a) || b.task.priority - a.task.priority || a.task.createdAt - b.task.createdAt);

  const urgent = [...needs, ...moving].slice(0, limit);
  const ended = done
    .filter(({ task }) => now - task.stateSince < DONE_SHOWN_MS)
    .sort((a, b) => b.task.stateSince - a.task.stateSince)
    .slice(0, Math.min(DONE_SHOWN, limit - urgent.length));
  const next = waiting.slice(0, limit - urgent.length - ended.length);

  return {
    steps: [...urgent, ...ended, ...next],
    more: steps.length - done.length - urgent.length - next.length,
    done: done.length,
    total: steps.length,
    waiting: waiting.length,
    isPart: steps.length !== data.project.progress.total,
  };
};
