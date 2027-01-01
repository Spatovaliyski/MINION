import type { Id, Ms, TimelineItem, TokenUse, WaitReason } from '@orc/contracts';
import { TaskState } from 'components/TaskState';
import { Button } from 'components/ui/Button';
import { useDecisions } from 'hooks/useDecisions';
import { useNow } from 'hooks/useNow';
import { useTranslation } from 'react-i18next';
import { formatElapsed, formatTokensShort } from 'utils/quantity';
import { toolText } from 'utils/toolText';
import { currentStep } from 'utils/transcript';
import cssClasses from './LiveRow.scss';

function Running({ turn, items, progressNote, usage }: { turn: { id: Id; startedAt: Ms }; items: readonly TimelineItem[]; progressNote: string | null; usage: TokenUse | null }) {
  const { t } = useTranslation();
  const now = useNow(1000);
  const step = currentStep(items, turn.id);
  // The agent's own note says more than "thinking", but less than the call it is making.
  const text = step.kind === 'tool' ? step.summary || toolText(t, step.name) : step.kind === 'thinking' && progressNote ? progressNote : t(`session.live.${step.kind}`);

  const tokens = usage && Object.values(usage).reduce((sum, count) => sum + count, 0);

  return (
    <div className={cssClasses.row}>
      <TaskState status="working" label={text} className={cssClasses.step} />
      <span className={cssClasses.time}>
        {formatElapsed(now - turn.startedAt)}
        {tokens !== null && ` · ${t('todo.tokens', { number: formatTokensShort(tokens) })}`}
      </span>
    </div>
  );
}

/** Nothing for the Manager to do until a worker reports, which looks like standing still without this. */
function Awaiting({ count, since }: LiveRow.Workers) {
  const { t } = useTranslation();
  const now = useNow(1000);

  return (
    <div className={cssClasses.row}>
      <TaskState status="working" label={t('teamMap.state.workers', { count })} />
      {since !== null && <span className={cssClasses.time}>{formatElapsed(now - since)}</span>}
    </div>
  );
}

function Paused({ projectId, role, name, reason }: LiveRow.PausedChat) {
  const { t } = useTranslation();
  const { busy, resumeChat } = useDecisions();
  return (
    <div className={cssClasses.row}>
      <TaskState status="needs_you" label={t('session.live.paused', { name, reason })} className={cssClasses.reason} />
      <Button size="sm" loading={busy} onClick={() => void resumeChat(projectId, role)}>
        {t('session.resume')}
      </Button>
    </div>
  );
}

/** The line above the composer: the step a turn is at and for how long, or why nothing runs. */
export function LiveRow({ turn, items, progressNote, usage = null, wait, paused, workers = null, silence = null }: LiveRow.Props) {
  const { t } = useTranslation();
  // A clock that goes on would claim that the agent is heard.
  if (silence !== null) {
    return (
      <div className={cssClasses.row}>
        <TaskState status="waiting" label={silence} className={cssClasses.reason} />
      </div>
    );
  }
  if (turn) return <Running turn={turn} items={items} progressNote={progressNote} usage={usage} />;
  if (paused) return <Paused {...paused} />;
  if (wait.length > 0) {
    return (
      <div className={cssClasses.row}>
        <TaskState status="waiting" label={t('session.live.waiting', { reason: wait.map(({ text }) => text).join(' · ') })} className={cssClasses.reason} />
      </div>
    );
  }
  return workers && <Awaiting {...workers} />;
}

export namespace LiveRow {
  export interface PausedChat {
    projectId: Id;
    role: string;
    /** As people call the role. */
    name: string;
    reason: string;
  }
  export interface Workers {
    count: number;
    /** Since when the longest of them has been at it. Null while none has a turn. */
    since: Ms | null;
  }
  export interface Props {
    turn: { id: Id; startedAt: Ms } | null;
    items: readonly TimelineItem[];
    /** The worker's last own words about its progress. */
    progressNote: string | null;
    /** Of this turn so far. Left out while nobody has said it. */
    usage?: TokenUse | null | undefined;
    wait: readonly WaitReason[];
    paused: PausedChat | null;
    /** Those the Manager waits for. Only in its chat. */
    workers?: Workers | null;
    /** Said in place of everything else while the computer of the agent doesn't answer. */
    silence?: string | null;
  }
}
