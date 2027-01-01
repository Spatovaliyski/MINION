import { APP_NAME } from '@orc/contracts';
import classnames from 'classnames';
import { Button } from 'components/ui/Button';
import { Card } from 'components/ui/Card';
import { useEnvironment } from 'hooks/useEnvironment';
import { useMachineName } from 'hooks/useMachines';
import { useMainComputer } from 'hooks/useMainComputer';
import { CircleAlert } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { formatTime } from 'utils/dateFormat';
import type { MainNeed } from 'utils/mainNeed';
import { AcceptMove } from './components/AcceptMove';
import { ChooseSide } from './components/ChooseSide';
import { ReviewArrival } from './components/ReviewArrival';
import cssClasses from './MainDecision.scss';

/** What the button that opens the question says. */
const OPEN: Record<MainNeed['kind'], string> = { proposal: 'mainComputer.proposal.accept', arrived: 'mainComputer.arrived.open', conflict: 'mainComputer.conflict.open' };

/** One thing to decide about the main computer of a project. Each opens what has to be read first, and only the PC itself can decide. */
export function MainDecision({ need, tools, className }: MainDecision.Props) {
  const { t } = useTranslation();
  const { isLocal } = useEnvironment();
  const nameOf = useMachineName();
  const { busy, stop } = useMainComputer();
  const [isOpen, setIsOpen] = React.useState(false);
  const name = nameOf(need.kind === 'conflict' ? need.project.main?.machineId : need.handover.machineId);
  const title = t(`mainComputer.${need.kind}.title`, { name });
  const expiresAt = need.kind === 'proposal' ? need.handover.expiresAt : null;
  const dialog = { open: isOpen, name, onClose: () => setIsOpen(false) };

  return (
    <Card className={classnames(cssClasses.card, tools !== undefined && cssClasses.docked, className)} role="group" aria-label={`${title}: ${need.name}`} tabIndex={-1}>
      <div className={cssClasses.header}>
        <CircleAlert size={14} strokeWidth={1.75} aria-hidden />
        <span className={cssClasses.kind}>{t('needs.kind.main')}</span>
        <span className={cssClasses.project}>{need.name}</span>
        {tools && <div className={cssClasses.tools}>{tools}</div>}
      </div>
      <div className={cssClasses.content}>
        <p className={cssClasses.title}>{title}</p>
        <p>
          {t(`mainComputer.${need.kind}.text`, { name })}
          {expiresAt !== null && ` ${t('mainComputer.proposal.until', { time: formatTime(expiresAt) })}`}
        </p>
      </div>
      {isLocal === false ? (
        <p className={cssClasses.note}>{t('mainComputer.only_pc', { app: APP_NAME })}</p>
      ) : (
        <div className={cssClasses.actions}>
          <Button kind="decision" disabled={busy || isLocal === null} onClick={() => setIsOpen(true)}>
            {t(OPEN[need.kind])}
          </Button>
          {need.kind === 'proposal' && (
            <Button loading={busy} disabled={isLocal === null} onClick={() => void stop(need.handover.id)}>
              {t('mainComputer.proposal.refuse')}
            </Button>
          )}
        </div>
      )}
      {need.kind === 'proposal' && <AcceptMove handover={need.handover} {...dialog} />}
      {need.kind === 'arrived' && <ReviewArrival handover={need.handover} {...dialog} />}
      {need.kind === 'conflict' && <ChooseSide project={need.project} {...dialog} />}
    </Card>
  );
}

export namespace MainDecision {
  export interface Props {
    need: MainNeed;
    /** Buttons at the top right that move or close the card. With them it stands above the message box, where its height has a limit. */
    tools?: React.ReactNode;
    className?: string | undefined;
  }
  /** What each of its dialogs gets. */
  export interface DialogProps {
    open: boolean;
    /** Of the other computer. */
    name: string;
    onClose: () => void;
  }
}
