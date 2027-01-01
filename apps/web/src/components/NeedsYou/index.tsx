import { LEAD_ROLE, type HoldView, type Id, type Note, type TaskView } from '@orc/contracts';
import { ApprovalCard } from 'components/ApprovalCard';
import { MainDecision } from 'components/MainDecision';
import { QuestionCard } from 'components/QuestionCard';
import { Button } from 'components/ui/Button';
import { Card } from 'components/ui/Card';
import { Dialog } from 'components/ui/Dialog';
import { TextArea } from 'components/ui/TextArea';
import { useDecisions } from 'hooks/useDecisions';
import { useNow } from 'hooks/useNow';
import { useTaskAddress } from 'hooks/useTaskAddress';
import { ChevronRight, CircleAlert } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { ATTENTION_ORDER, type Attention } from 'utils/attention';
import { formatAge, formatDateTime } from 'utils/dateFormat';
import type { OverviewData } from 'utils/liveViews';
import { NEEDS_PARAM, paths } from 'utils/paths';
import { closeLine } from 'utils/taskLine';
import cssClasses from './NeedsYou.scss';

const AGE_TICK_MS = 30_000;

/** A task that used up its attempts: try again, with advice if the owner has any, or give up. */
function FailedTask({ task }: { task: TaskView }) {
  const { t } = useTranslation();
  const { busy, act } = useDecisions();
  const [advice, setAdvice] = React.useState('');
  const [confirming, setConfirming] = React.useState(false);

  return (
    <Card className={cssClasses.card}>
      <div className={cssClasses.title}>{task.title}</div>
      <p className={cssClasses.reason}>{task.lastError ?? t('needs.no_error')}</p>
      {confirming ? (
        <>
          <p>{t(task.kind === 'report' ? 'needs.cancel_report_question' : 'needs.cancel_task_question', { title: task.title })}</p>
          <div className={cssClasses.actions}>
            <Button size="sm" onClick={() => setConfirming(false)}>
              {t('needs.keep_task')}
            </Button>
            <Button size="sm" kind="danger" loading={busy} onClick={() => void act(task.id, { action: 'cancel' })}>
              {t('needs.cancel_task')}
            </Button>
          </div>
        </>
      ) : (
        <>
          <TextArea label={t('needs.advice')} rows={2} value={advice} onChange={event => setAdvice(event.target.value)} />
          <div className={cssClasses.actions}>
            <Button size="sm" disabled={busy} onClick={() => setConfirming(true)}>
              {t('needs.cancel_task')}
            </Button>
            <Button
              size="sm"
              kind="primary"
              loading={busy}
              onClick={() => void act(task.id, { action: 'resolve', message: advice.trim() || undefined })}
            >
              {t('needs.try_again')}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}

/** What the owner does about it needs the whole task: its result, or what it waits for. */
function OpenTask({ task, text }: { task: TaskView; text: string }) {
  return (
    <Card className={cssClasses.card}>
      <div className={cssClasses.title}>{task.title}</div>
      <p className={cssClasses.reason}>{text}</p>
    </Card>
  );
}

function Hold({ hold, overview }: { hold: HoldView; overview: OverviewData }) {
  const { t } = useTranslation();
  const { busy, releaseHold, act } = useDecisions();
  const task = overview.tasks.find(row => row.id === hold.taskId);

  return (
    <Card className={cssClasses.card}>
      <div className={cssClasses.title}>{t(`needs.hold.${hold.kind}`)}</div>
      <div className={cssClasses.note}>{task ? t('needs.one_task', { title: task.title }) : t('needs.whole_project')}</div>
      {hold.reason && <p className={cssClasses.reason}>{hold.reason}</p>}
      <div className={cssClasses.actions}>
        {hold.expiresAt !== null && <span className={cssClasses.note}>{t('needs.until', { time: formatDateTime(hold.expiresAt) })}</span>}
        {hold.kind === 'base_blocked' && hold.taskId !== null ? (
          <Button size="sm" loading={busy} onClick={() => void act(hold.taskId!, { action: 'retry_merge' })}>
            {t('needs.merge_again')}
          </Button>
        ) : (
          <Button size="sm" loading={busy} onClick={() => void releaseHold(hold.id)}>
            {t('needs.release')}
          </Button>
        )}
      </div>
    </Card>
  );
}

function PausedChat({ projectId, role, title, reason }: { projectId: string; role: string; title: string; reason: string }) {
  const { t } = useTranslation();
  const { busy, resumeChat } = useDecisions();
  const isLead = role === LEAD_ROLE;
  return (
    <Card className={cssClasses.card}>
      {!isLead && <div className={cssClasses.title}>{title}</div>}
      <p className={cssClasses.reason}>{reason}</p>
      <div className={cssClasses.actions}>
        {!isLead && (
          <Link to={paths.role(projectId, role)} className={cssClasses.link}>
            {t('needs.open_role', { role: title })}
          </Link>
        )}
        <Button size="sm" kind="primary" loading={busy} onClick={() => void resumeChat(projectId, role)}>
          {isLead ? t('needs.resume_lead') : t('needs.resume_role', { role: title })}
        </Button>
      </div>
    </Card>
  );
}

/** A note that an agent proposes. It is decided where the other notes are. */
function Proposal({ note }: { note: Note }) {
  const { t } = useTranslation();
  return (
    <Card className={cssClasses.card}>
      <p className={cssClasses.reason}>{note.text}</p>
      <Link to={paths.notes(note.projectId)} className={cssClasses.link}>
        {t('needs.open_note')}
      </Link>
    </Card>
  );
}

/** The task an entry is about, if it is about exactly one. */
const taskIdOf = (item: Attention): Id | null => {
  switch (item.kind) {
    case 'task':
    case 'stuck':
    case 'left':
    case 'close':
    case 'declined':
      return item.task.id;
    case 'danger':
    case 'approval':
      return item.approval.taskId;
    case 'hold':
    case 'merge':
      return item.hold.taskId;
    case 'question':
      return item.question.taskIds.length === 1 ? item.question.taskIds[0]! : null;
    default:
      return null;
  }
};

const createdAt = (item: Attention): number | null => {
  switch (item.kind) {
    case 'question':
      return item.question.createdAt;
    case 'danger':
    case 'approval':
      return item.approval.createdAt;
    case 'task':
    case 'stuck':
    case 'left':
    case 'close':
    case 'declined':
      return item.task.updatedAt;
    case 'hold':
    case 'merge':
      return item.hold.createdAt;
    case 'note':
      return item.note.createdAt;
    default:
      return null;
  }
};

function Body({ item, overview }: { item: Attention; overview: OverviewData }) {
  const { t } = useTranslation();
  switch (item.kind) {
    case 'machine':
      return (
        <Card className={cssClasses.card}>
          <p className={cssClasses.reason}>{item.reason.text}</p>
        </Card>
      );
    case 'question':
      return <QuestionCard question={item.question} />;
    case 'danger':
    case 'approval':
      return <ApprovalCard approval={item.approval} />;
    case 'task':
      return <FailedTask task={item.task} />;
    case 'close':
      return <OpenTask task={item.task} text={t(closeLine(item.task))} />;
    case 'left':
      return <OpenTask task={item.task} text={t('board.line.left')} />;
    case 'main':
      return <MainDecision need={item.need} />;
    case 'declined':
      return <OpenTask task={item.task} text={t('board.wait.declined')} />;
    case 'stuck':
      return <OpenTask task={item.task} text={item.task.wait.map(({ text }) => text).join('. ')} />;
    case 'lead':
      return <PausedChat projectId={item.project.id} role={LEAD_ROLE} title="" reason={item.reason} />;
    case 'role':
      return <PausedChat projectId={item.project.id} role={item.role} title={item.title} reason={item.reason} />;
    case 'hold':
    case 'merge':
      return <Hold hold={item.hold} overview={overview} />;
    case 'note':
      return <Proposal note={item.note} />;
  }
}

function List({ items, overview, pointed }: { items: readonly Attention[]; overview: OverviewData; pointed: string | null }) {
  const { t } = useTranslation();
  const now = useNow(AGE_TICK_MS);
  const { linkTo } = useTaskAddress();
  const nameOf = (projectId: string | null) => overview.projects.find(project => project.id === projectId)?.name;

  // Stays open when the last item is done, so the panel doesn't vanish under the finger.
  if (items.length === 0) return <p>{t('needs.empty')}</p>;
  return (
    <ul className={cssClasses.list}>
      {items.map(item => {
        const at = createdAt(item);
        const task = overview.tasks.find(row => row.id === taskIdOf(item));
        return (
          // The one asked for takes the focus itself, not a button in it, so that Enter does nothing to it.
          <li key={item.key} className={cssClasses.item} {...(item.key === pointed && { tabIndex: -1, 'data-autofocus': true })}>
            <div className={cssClasses.meta}>
              <span className={cssClasses.kind}>{t(`needs.kind.${item.kind}`)}</span>
              {nameOf(item.projectId) && <span>{nameOf(item.projectId)}</span>}
              {at !== null && <span>{formatAge(at, now)}</span>}
              {task && (
                <Link to={linkTo(task.id)} className={cssClasses.link} aria-label={t('needs.open_task_named', { title: task.title })}>
                  {t('needs.open_task')}
                </Link>
              )}
            </div>
            <Body item={item} overview={overview} />
          </li>
        );
      })}
    </ul>
  );
}

/** The strip that appears only when something waits for the owner, and the panel to deal with it. */
export function NeedsYou({ items, overview }: NeedsYou.Props) {
  const { t } = useTranslation();
  const [open, setOpen] = React.useState(false);
  /** The entry that the address asked for. */
  const [pointed, setPointed] = React.useState<string | null>(null);
  const [params, setParams] = useSearchParams();

  // Asked for by the address, such as from a notification. Taken out of it, so that links made from it don't carry it on.
  const asked = params.get(NEEDS_PARAM);
  React.useEffect(() => {
    if (asked === null) return;
    setOpen(true);
    setPointed(asked);
    const rest = new URLSearchParams(params);
    rest.delete(NEEDS_PARAM);
    setParams(rest, { replace: true });
  }, [asked, params, setParams]);

  const counts = ATTENTION_ORDER.map(kind => ({ kind, count: items.filter(item => item.kind === kind).length }))
    .filter(({ count }) => count > 0)
    .map(({ kind, count }) => t(`needs.count.${kind}`, { count }))
    .join(', ');

  return (
    <>
      {items.length > 0 && (
        <div className={cssClasses.strip} role="status">
          <CircleAlert className={cssClasses.icon} size={16} strokeWidth={1.75} aria-hidden />
          <strong>{t('needs.strip')}</strong>
          <span className={cssClasses.text}>{counts}</span>
          {/* A phone has no room to name them, so it says how many there are. */}
          <span className={cssClasses.total}>{items.length}</span>
          <Button
            size="sm"
            className={cssClasses.open}
            onClick={() => {
              setPointed(null);
              setOpen(true);
            }}
          >
            <span className={cssClasses.word}>{t('needs.open')}</span>
            <ChevronRight className={cssClasses.chevron} size={16} strokeWidth={1.75} aria-hidden />
          </Button>
        </div>
      )}
      <Dialog open={open} title={t('needs.title')} placement="right-wide" onClose={() => setOpen(false)}>
        {/* What a link opens would otherwise be behind this panel. */}
        <div onClick={event => (event.target as Element).closest('a') && setOpen(false)}>
          <List items={items} overview={overview} pointed={pointed} />
        </div>
      </Dialog>
    </>
  );
}

export namespace NeedsYou {
  export interface Props {
    /** From `attentionList`. */
    items: readonly Attention[];
    /** For the names of projects and tasks. */
    overview: OverviewData;
  }
}
