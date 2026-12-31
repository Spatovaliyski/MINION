import type { BrainStatus } from '@orc/contracts';
import { TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from 'utils/dateFormat';
import cssClasses from './Notices.scss';

/** What the owner should know about the index: why the last one failed, and mistakes in the project's own files. */
export function Notices({ status }: { status: BrainStatus }) {
  const { t } = useTranslation();
  const { problems } = status;
  return (
    <>
      {status.state === 'failed' && (
        <div className={cssClasses.failed} role="alert">
          <p>{status.indexedAt === null ? t('brain.first.failed') : t('brain.failed', { time: formatDateTime(status.indexedAt) })}</p>
          {status.error && <p className={cssClasses.detail}>{status.error}</p>}
        </div>
      )}
      {problems.length > 0 && (
        <details className={cssClasses.problems}>
          <summary>
            <TriangleAlert size={16} strokeWidth={1.75} aria-hidden />
            {t('brain.problems.title', { count: problems.length })}
          </summary>
          <p>{t('brain.problems.hint')}</p>
          <ul>
            {problems.map((problem, i) => (
              <li key={`${i}:${problem}`}>{problem}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
