import { isTaskDone, type Id, type Role, type SessionView } from '@orc/contracts';
import classnames from 'classnames';
import { Elapsed } from 'components/Elapsed';
import { Facts } from 'components/Facts';
import { TaskState } from 'components/TaskState';
import { TeamNow } from 'components/TeamNow';
import { TodoList } from 'components/TodoList';
import { Skeleton } from 'components/ui/Skeleton';
import { useConnection, useProject } from 'hooks/useLive';
import { useNow } from 'hooks/useNow';
import { useTaskAddress } from 'hooks/useTaskAddress';
import { ChevronDown } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { stateLabel } from 'utils/fixing';
import { talksOf } from 'utils/going';
import type { ProjectData } from 'utils/liveViews';
import { paths } from 'utils/paths';
import { planOf, type PlanStep } from 'utils/plan';
import { roleNameOf, titleOf } from 'utils/roleChats';
import { lineText } from 'utils/taskLine';
import { taskTodo, todoProgress, type TodoProgress } from 'utils/todoProgress';
import cssClasses from './AgentsPanel.scss';

/** Finished tasks leave the list by the clock. */
const TICK_MS = 10_000;
/** More is a list to read, and the board is the better one. */
const STEPS_SHOWN = 20;

/** How far an agent is, and its steps on request. */
function Todo({ progress, of, isOpen, onToggle }: { progress: TodoProgress; of: string; isOpen: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <button type="button" className={cssClasses.fold} aria-expanded={isOpen} aria-label={t('plan.steps_of', { name: of })} onClick={onToggle}>
        <progress className={cssClasses.bar} aria-hidden max={progress.total} value={progress.done} />
        <span className={cssClasses.count}>{t('plan.done_short', { done: progress.done, total: progress.total })}</span>
        <ChevronDown size={14} strokeWidth={1.75} aria-hidden className={classnames(cssClasses.arrow, isOpen && cssClasses.up)} />
      </button>
      {isOpen && <TodoList progress={progress} />}
    </>
  );
}

function Step({ step: { task, status, movement, lines, since }, roles, isAway, children }: StepProps) {
  const { t } = useTranslation();
  const { linkTo } = useTaskAddress();
  // Who is at it, as far as anybody is.
  const text = [...(isTaskDone(task.state) ? [] : [titleOf(roles, task.role)]), ...lines.map(line => lineText(line, t))].join(' · ');
  const isQuiet = movement === null && status !== 'needs_you' && status !== 'failed';

  return (
    <li className={classnames(cssClasses.agent, isQuiet && cssClasses.quiet)}>
      <Link to={linkTo(task.id)} className={cssClasses.link}>
        <TaskState status={status} label={stateLabel(task, status, t)} isIconOnly isMoving={movement !== null} isStill={isAway} className={cssClasses.mark} />
        <span className={cssClasses.name} title={task.title}>
          {task.title}
        </span>
        {since !== null && !isAway && <Elapsed since={since} label={t('plan.since')} />}
        {text !== '' && (
          <span className={cssClasses.text} title={text}>
            {text}
          </span>
        )}
      </Link>
      {children}
    </li>
  );
}

interface StepProps {
  step: PlanStep;
  roles: readonly Role[];
  isAway: boolean;
  children?: React.ReactNode;
}

function Agents({ data, session, facts }: { data: ProjectData; session: SessionView | undefined; facts: readonly Facts.Fact[] }) {
  const { t } = useTranslation();
  const { connection } = useConnection();
  const now = useNow(TICK_MS);
  const isAway = connection === 'offline';
  /** What the owner has folded or unfolded. The others are open while few agents work. */
  const [folded, setFolded] = React.useState<Readonly<Record<Id, boolean>>>({});

  const { id } = data.project;
  const plan = planOf(data, now, STEPS_SHOWN);
  const talks = talksOf(data, id);
  const own = session?.taskId === null && !isAway ? todoProgress(session) : null;
  const todos = plan.steps.flatMap(({ task }) => {
    const todo = isAway ? null : taskTodo(task, data.sessions);
    return todo ? [[task.id, todo] as const] : [];
  });
  const isOpen = (key: Id) => !(folded[key] ?? todos.length > 2);
  const toggle = (key: Id) => setFolded(now => ({ ...now, [key]: isOpen(key) }));
  const isEmpty = plan.total === 0 && talks.length === 0 && !own;

  return (
    <>
      {isEmpty ? (
        <p className={cssClasses.note}>{t('plan.empty')}</p>
      ) : (
        <section className={cssClasses.team} aria-label={t('plan.label')}>
          <div className={cssClasses.head}>
            <TeamNow data={data} plan={plan} isAway={isAway} />
            {plan.total > 0 && plan.done < plan.total && (
              <span className={cssClasses.count}>{t(plan.isPart ? 'plan.done_goal' : 'plan.done', { done: plan.done, total: plan.total })}</span>
            )}
          </div>
          {plan.total > 0 && <progress className={cssClasses.bar} aria-hidden max={plan.total} value={plan.done} />}
          <ul className={cssClasses.list}>
            {own && session && (
              <li className={cssClasses.agent}>
                <div className={cssClasses.link}>
                  <TaskState status={session.runningTurn ? 'working' : 'waiting'} isIconOnly className={cssClasses.mark} />
                  <span className={cssClasses.name}>{roleNameOf(data.roles, session.role, t)}</span>
                  {session.runningTurn && <Elapsed since={session.runningTurn.startedAt} label={t('plan.since')} />}
                </div>
                <Todo progress={own} of={roleNameOf(data.roles, session.role, t)} isOpen={isOpen(session.id)} onToggle={() => toggle(session.id)} />
              </li>
            )}
            {plan.steps.map(step => {
              const todo = todos.find(([taskId]) => taskId === step.task.id)?.[1];
              return (
                <Step key={step.task.id} step={step} roles={data.roles} isAway={isAway}>
                  {todo && <Todo progress={todo} of={step.task.title} isOpen={isOpen(step.task.id)} onToggle={() => toggle(step.task.id)} />}
                </Step>
              );
            })}
            {talks
              .filter(({ role }) => !(own && role === session?.role))
              .map(({ role, since }) => (
                <li key={role} className={cssClasses.agent}>
                  <Link to={paths.role(id, role)} className={cssClasses.link}>
                    <TaskState status="working" isIconOnly isStill={isAway} className={cssClasses.mark} />
                    <span className={cssClasses.name}>{roleNameOf(data.roles, role, t)}</span>
                    {!isAway && <Elapsed since={since} label={t('plan.since')} />}
                    <span className={cssClasses.text}>{t('plan.step.working')}</span>
                  </Link>
                </li>
              ))}
          </ul>
          {plan.more > 0 && (
            <Link to={paths.board(id)} className={cssClasses.more}>
              {t('plan.more', { count: plan.more })}
            </Link>
          )}
        </section>
      )}
      {facts.length > 0 && (
        <section className={cssClasses.chat}>
          <h3 className={cssClasses.title}>{t('facts.chat')}</h3>
          <Facts facts={facts} label={t('facts.chat')} />
        </section>
      )}
    </>
  );
}

/**
 * Who works on what, for the side panel: every agent with its task, for how long, and its own steps. Made
 * from what the app knows, so no agent is asked for it. Below it, what the chat beside it runs with.
 */
export function AgentsPanel({ projectId, sessionId = null, facts = [] }: AgentsPanel.Props) {
  const { project: data } = useProject(projectId);
  if (!data) return <Skeleton shape="block" />;
  const shownId = sessionId ?? data.leadSessionId;
  return <Agents data={data} session={data.sessions.find(({ id }) => id === shownId)} facts={facts} />;
}

export namespace AgentsPanel {
  export interface Props {
    projectId: Id;
    /** The chat beside it, whose agent's own steps come first. Left out: the Manager's. */
    sessionId?: Id | null;
    facts?: readonly Facts.Fact[];
  }
}
