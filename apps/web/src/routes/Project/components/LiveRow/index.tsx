import type { Id, WaitReason } from '@orc/contracts';
import { TaskState } from 'components/TaskState';
import { Button } from 'components/ui/Button';
import { useDecisions } from 'hooks/useDecisions';
import { useTranslation } from 'react-i18next';
import cssClasses from './LiveRow.scss';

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

/** The line above the composer while no turn runs: why that is. What a turn does stands at the end of the chat. */
export function LiveRow({ wait, paused, silence = null }: LiveRow.Props) {
  const { t } = useTranslation();
  if (silence !== null) {
    return (
      <div className={cssClasses.row}>
        <TaskState status="waiting" label={silence} className={cssClasses.reason} />
      </div>
    );
  }
  if (paused) return <Paused {...paused} />;
  if (wait.length === 0) return null;
  return (
    <div className={cssClasses.row}>
      <TaskState status="waiting" label={t('session.live.waiting', { reason: wait.map(({ text }) => text).join(' · ') })} className={cssClasses.reason} />
    </div>
  );
}

export namespace LiveRow {
  export interface PausedChat {
    projectId: Id;
    role: string;
    /** As people call the role. */
    name: string;
    reason: string;
  }
  export interface Props {
    wait: readonly WaitReason[];
    paused: PausedChat | null;
    /** Said in place of everything else while the computer of the agent doesn't answer. */
    silence?: string | null;
  }
}
