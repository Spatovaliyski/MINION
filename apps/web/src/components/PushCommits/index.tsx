import type { PushList, PushRemote } from '@orc/contracts';
import { Badge } from 'components/ui/Badge';
import { useTranslation } from 'react-i18next';
import { shortSha } from 'utils/shortSha';
import cssClasses from './PushCommits.scss';

/** What a push takes online, newest first, and where to. A commit that MINION didn't make is marked, because nobody may expect it there. */
export function PushCommits({ list: { count, others, commits }, remote, intro }: PushCommits.Props) {
  const { t } = useTranslation();
  return (
    <div className={cssClasses.wrapper}>
      <p className={cssClasses.text}>{intro ?? t('push.online', { count })}</p>
      <ul className={cssClasses.list} aria-label={t('push.title', { name: remote.name })} tabIndex={0}>
        {commits.map(({ sha, title, taskId }) => (
          <li key={sha}>
            <span className={cssClasses.title}>{title}</span>
            {taskId === null && <Badge tone="warn">{t('push.not_made')}</Badge>}
            <span className={cssClasses.sha}>{shortSha(sha)}</span>
          </li>
        ))}
        {count > commits.length && <li className={cssClasses.note}>{t('push.more', { count: count - commits.length })}</li>}
      </ul>
      {others > 0 && <p className={cssClasses.warning}>{t('push.others', { count: others })}</p>}
      <p className={cssClasses.note}>{t('push.to', { branch: remote.branch, address: remote.address })}</p>
    </div>
  );
}

export namespace PushCommits {
  export interface Props {
    list: PushList;
    remote: PushRemote;
    /** In place of the words that only say how many go online. */
    intro?: string;
  }
}
