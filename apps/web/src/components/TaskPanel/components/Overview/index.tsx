import type { Handoff, QuestionView, TaskDetail, TaskView } from '@orc/contracts';
import { Markdown } from 'components/Markdown';
import { PictureThumbnails } from 'components/PictureThumbnails';
import { QuestionCard } from 'components/QuestionCard';
import { TaskState } from 'components/TaskState';
import { Button } from 'components/ui/Button';
import { useTaskActions } from 'hooks/useTaskActions';
import { useTaskAddress } from 'hooks/useTaskAddress';
import type * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { formatDateTime } from 'utils/dateFormat';
import { storedPictures } from 'utils/pictures';
import { shortSha } from 'utils/shortSha';
import { lineText } from 'utils/taskLine';
import { isUnchanged, taskStatus } from 'utils/taskStatus';
import { tokenLine } from 'utils/tokenLine';
import cssClasses from './Overview.scss';

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className={cssClasses.section}>
      <h3 className={cssClasses.title}>{title}</h3>
      {hint && <p className={cssClasses.hint}>{hint}</p>}
      {children}
    </section>
  );
}

function Dependencies({ task, others }: { task: TaskView; others: readonly TaskView[] }) {
  const { t } = useTranslation();
  const { linkTo } = useTaskAddress();
  const { busy, setDependencies } = useTaskActions();
  const rows = task.dependsOn.flatMap(id => others.find(other => other.id === id) ?? []);
  const isStuck = task.state === 'ready' && rows.some(row => row.state === 'cancelled');

  return (
    <Section title={t('taskPanel.depends')} hint={isStuck ? t('taskPanel.depends_cancelled') : undefined}>
      <ul className={cssClasses.dependencies}>
        {rows.map(row => (
          <li key={row.id} className={cssClasses.dependency}>
            <Link className={cssClasses.link} to={linkTo(row.id)}>
              {row.title}
            </Link>
            <TaskState status={taskStatus(row)} />
            {isStuck && row.state === 'cancelled' && (
              <Button size="sm" loading={busy} onClick={() => void setDependencies(task.id, task.dependsOn.filter(id => id !== row.id))}>
                {t('taskPanel.drop_dependency')}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

const HANDOFF_LISTS = ['done', 'decisions', 'checks', 'remaining', 'risks'] as const;

function HandoffNote({ handoff }: { handoff: Handoff }) {
  const { t } = useTranslation();
  return (
    <details className={cssClasses.handoff}>
      <summary>{t('taskPanel.handoff.title')}</summary>
      <div className={cssClasses.parts}>
        <p className={cssClasses.hint}>{t(`taskPanel.handoff.by_${handoff.by}`, { time: formatDateTime(handoff.at) })}</p>
        {handoff.goal && (
          <div>
            <h4>{t('taskPanel.handoff.goal')}</h4>
            <p className={cssClasses.plain}>{handoff.goal}</p>
          </div>
        )}
        {HANDOFF_LISTS.filter(name => handoff[name].length > 0).map(name => (
          <div key={name}>
            <h4>{t(`taskPanel.handoff.${name}`)}</h4>
            <ul>
              {handoff[name].map((line, index) => (
                <li key={index} className={cssClasses.plain}>
                  {line}
                </li>
              ))}
            </ul>
          </div>
        ))}
        {handoff.commits.length > 0 && (
          <div>
            <h4>{t('taskPanel.handoff.commits')}</h4>
            <ul>
              {handoff.commits.map(commit => (
                <li key={commit.sha} className={cssClasses.plain}>
                  <code>{shortSha(commit.sha)}</code> {commit.subject}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </details>
  );
}

/** What the task asks for, and what its agent left behind. */
export function Overview({ task, detail, report, tasks, answered }: Overview.Props) {
  const { t } = useTranslation();
  const used = tokenLine(task.usage);
  return (
    <>
      {/* First: with a result, that is what the owner came for. */}
      {report && (
        <Section title={t('taskPanel.report')} hint={t('taskPanel.report_hint')}>
          <Markdown text={report.text} />
        </Section>
      )}
      {!report && detail.submissionSummary && (
        <Section title={t('taskPanel.summary')} hint={isUnchanged(task) ? undefined : t('taskPanel.summary_hint')}>
          <Markdown text={detail.submissionSummary} />
        </Section>
      )}
      <Section title={t('taskPanel.brief')}>
        <Markdown text={detail.brief} />
        <PictureThumbnails pictures={storedPictures(detail.pictures)} />
      </Section>
      <Section title={t('taskPanel.acceptance')}>
        <Markdown text={detail.acceptance} />
      </Section>
      {task.dependsOn.length > 0 && <Dependencies task={task} others={tasks} />}
      {answered.length > 0 && (
        <Section title={t('taskPanel.questions')}>
          {answered.map(question => (
            <QuestionCard key={question.id} question={question} />
          ))}
        </Section>
      )}
      {used && (
        <Section title={t('taskPanel.usage.title')} hint={t('taskPanel.usage.hint')}>
          <p>{lineText(used, t)}</p>
        </Section>
      )}
      {detail.handoff && <HandoffNote handoff={detail.handoff} />}
    </>
  );
}

export namespace Overview {
  export interface Props {
    task: TaskView;
    detail: TaskDetail;
    /** The one to read, which can be older than that of the detail. */
    report: TaskDetail['report'];
    /** All tasks of the project, for the names of the ones this depends on. */
    tasks: readonly TaskView[];
    answered: readonly QuestionView[];
  }
}
