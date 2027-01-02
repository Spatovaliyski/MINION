import type { AwayItem, TaskView } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { IconButton } from 'components/ui/IconButton';
import { useAway } from 'hooks/useAway';
import { useOverview } from 'hooks/useLive';
import { useTaskActions } from 'hooks/useTaskActions';
import { useTaskAddress } from 'hooks/useTaskAddress';
import { useToast } from 'hooks/useToast';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { formatDateTime } from 'utils/dateFormat';
import { needsCount } from 'utils/managerState';
import { paths } from 'utils/paths';
import { takenBackBy } from 'utils/takenBack';
import cssClasses from './AwayCard.scss';

/** What a request was about, or nothing more than its task for a merge. An agent wrote both texts. */
function Item({ item, tasks }: { item: AwayItem; tasks: readonly TaskView[] }) {
  const { t } = useTranslation();
  const { linkTo } = useTaskAddress();
  const { busy, act } = useTaskActions();
  const { addToast } = useToast();
  const back = item.kind === 'merged' ? takenBackBy(tasks, item.taskId) : undefined;
  const what = item.kind === 'merged' ? `away.merged.${item.by ?? 'unknown'}` : `away.request.${item.by}_${item.did}`;

  return (
    <li className={cssClasses.item}>
      <div className={cssClasses.words}>
        <p className={cssClasses.what}>
          {t(what)}{' '}
          <Link className={cssClasses.link} to={linkTo(item.taskId)}>
            {item.taskTitle}
          </Link>
        </p>
        {item.kind === 'request' && <p className={cssClasses.command}>{item.title}</p>}
        {item.reason && <p className={cssClasses.reason}>{item.reason}</p>}
      </div>
      <time className={cssClasses.time} dateTime={new Date(item.at).toISOString()}>
        {formatDateTime(item.at)}
      </time>
      {item.kind === 'merged' &&
        (back ? (
          <Link className={cssClasses.link} to={linkTo(back.id)}>
            {t(back.state === 'merged' ? 'away.taken_back' : 'away.taking_back')}
          </Link>
        ) : (
          <Button
            size="sm"
            loading={busy}
            aria-label={t('away.take_back_of', { title: item.taskTitle })}
            onClick={async () => {
              if ((await act(item.taskId, { action: 'take_back' })) === 'done') addToast({ kind: 'success', message: t('taskPanel.action.take_back_sent') });
            }}
          >
            {t('away.take_back')}
          </Button>
        ))}
    </li>
  );
}

/** After a break: what was decided and merged without the owner, and how much waits for them. Gone once they close it. */
export function AwayCard({ projectId, tasks }: AwayCard.Props) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const overview = useOverview();
  const { away, dismiss } = useAway(projectId);
  if (!away) return null;
  const needs = overview ? needsCount(overview, projectId) : 0;

  return (
    <section className={cssClasses.card} aria-label={t('away.title')}>
      <div className={cssClasses.head}>
        <h2 className={cssClasses.title}>{t('away.title')}</h2>
        {needs > 0 && (
          <Link className={cssClasses.link} to={paths.needsYou(pathname)}>
            {t('away.waiting', { count: needs })}
          </Link>
        )}
        <IconButton className={cssClasses.close} label={t('away.close')} icon={<X size={16} strokeWidth={1.75} />} onClick={dismiss} />
      </div>
      <ul className={cssClasses.items}>
        {away.items.map(item => (
          <Item key={`${item.kind}:${item.id}`} item={item} tasks={tasks} />
        ))}
      </ul>
      {away.count > away.items.length && <p className={cssClasses.more}>{t('away.more', { count: away.count - away.items.length })}</p>}
    </section>
  );
}

export namespace AwayCard {
  export interface Props {
    projectId: string;
    tasks: readonly TaskView[];
  }
}
