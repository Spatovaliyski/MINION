import type { AccountView, Id, Ms, Role, RoleBinding } from '@orc/contracts';
import classnames from 'classnames';
import { AccountLine } from 'components/AccountLine';
import { BrandMark } from 'components/BrandMark';
import { Elapsed } from 'components/Elapsed';
import { TaskProgress } from 'components/TaskProgress';
import { TaskState } from 'components/TaskState';
import { Button } from 'components/ui/Button';
import { Card } from 'components/ui/Card';
import { useConnection } from 'hooks/useLive';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { goingStatus, goingText } from 'utils/going';
import type { ManagerState } from 'utils/managerState';
import { FOCUS_COMPOSER, paths } from 'utils/paths';
import { lineText, waitLines, type Line } from 'utils/taskLine';
import type { ShownStatus, TaskStatus } from 'utils/taskStatus';
import cssClasses from './ManagerCard.scss';

/** The Manager is no task, but it shows its state like one: the same icon and colour say whose move it is. */
const STATUS: Record<Exclude<ManagerState['kind'], 'busy'>, ShownStatus> = {
  working: 'working',
  paused: 'needs_you',
  waiting: 'waiting',
  idle: 'waiting',
  none: 'waiting',
};

const linesOf = (state: ManagerState, now: Ms): Line[] => {
  if (state.kind === 'waiting') return waitLines(state.reasons, now);
  return state.kind === 'paused' ? [{ text: state.reason }] : [];
};

/** Who plans the project's work, what it is doing now and how far the project's tasks are. */
export function ManagerCard({ projectId, name, state, account, choice, contacts, statuses, now, isCompact }: ManagerCard.Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const isAway = useConnection().connection === 'offline';
  // What it waits for says whose move it is.
  const isBusy = state.kind === 'busy';
  const isUnknown = isAway && (isBusy || state.kind === 'working');
  const word = isUnknown ? t('teamMap.state.away') : isBusy ? t('teamMap.state.busy', { what: goingText(state.going, t) }) : t(`teamMap.state.${state.kind}`);
  const since = state.kind === 'working' ? state.since : isBusy ? state.going.since : null;

  return (
    <Card className={cssClasses.card} data-manager>
      <div className={cssClasses.header}>
        <BrandMark />
        <div className={cssClasses.about}>
          <h3 className={cssClasses.name}>{name}</h3>
          <div className={cssClasses.state}>
            <TaskState status={isUnknown ? 'waiting' : isBusy ? goingStatus(state.going) : STATUS[state.kind]} label={word} isMoving={isBusy} isStill={isAway} className={cssClasses.word} />
            {since !== null && !isAway && <Elapsed since={since} label={t(isBusy ? 'board.for' : 'board.working_for')} inMinutes />}
          </div>
        </div>
        {/* A phone has no room for it, but it must say that the Manager can't work. */}
        <AccountLine account={account} choice={choice} className={account && cssClasses.account} />
        {/* A Manager that has not started yet is written its first goal right away. */}
        <Button size="sm" onClick={() => void navigate(paths.lead(projectId), { state: state.kind === 'none' ? FOCUS_COMPOSER : undefined })}>
          {t(isCompact ? 'sidebar.chat' : 'teamMap.open_chat')}
        </Button>
      </div>
      {linesOf(state, now).map(line => (
        // Orange only for what is the owner's to lift: a wait ends by itself.
        <p key={lineText(line, t)} className={classnames(cssClasses.reason, state.kind === 'paused' && cssClasses.paused)}>
          {lineText(line, t)}
        </p>
      ))}
      {contacts.length > 0 && <p className={cssClasses.contacts}>{t('teamMap.contacts', { names: contacts.map(({ title }) => title).join(', ') })}</p>}
      <TaskProgress statuses={statuses} isAway={isAway} variant="wide" className={cssClasses.progress} />
    </Card>
  );
}

export namespace ManagerCard {
  export interface Props {
    projectId: Id;
    /** What the owner calls it. */
    name: string;
    state: ManagerState;
    account?: AccountView;
    /** The model and effort it uses that account with. */
    choice?: RoleBinding;
    /** The roles it may ask directly. */
    contacts: readonly Role[];
    /** One for each of the project's tasks. */
    statuses: readonly TaskStatus[];
    now: Ms;
    /** A phone or a narrow window. */
    isCompact: boolean;
  }
}
