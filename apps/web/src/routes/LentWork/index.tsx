import type { LentWork } from '@orc/contracts';
import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import { Group } from 'components/Group';
import { Page } from 'components/Page';
import { Row } from 'components/Row';
import { Skeleton } from 'components/ui/Skeleton';
import { useOverview } from 'hooks/useLive';
import { AppFrame } from 'layouts/AppFrame';
import { CircleX, MonitorCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { paths } from 'utils/paths';
import { WorkRow } from './components/WorkRow';
import { useLentWorks } from './hooks/useLentWorks';
import cssClasses from './LentWork.scss';

function WorkList({ works }: { works: readonly LentWork[] }) {
  return (
    <ul className={cssClasses.list}>
      {works.map(work => (
        <WorkRow key={`${work.machineId}/${work.jobId}`} work={work} />
      ))}
    </ul>
  );
}

/** What this computer does for others, to look at. It is the first page of one that has no project and lends itself. */
export function LentWorks() {
  const { t } = useTranslation();
  const overview = useOverview();
  const { works, error, reload } = useLentWorks();

  return (
    <AppFrame title={t('lentWork.title')} description={t('lentWork.description')}>
      <Page className={cssClasses.page}>
        {works ? (
          <>
            <Group title={t('lentWork.running')}>
              {works.running.length > 0 ? <WorkList works={works.running} /> : <EmptyPlaceholder icon={MonitorCheck} isRow message={t('lentWork.none')} />}
            </Group>
            {works.ended.length > 0 && (
              <Group title={t('lentWork.ended')} description={t('lentWork.ended_hint')}>
                <WorkList works={works.ended} />
              </Group>
            )}
          </>
        ) : error ? (
          <EmptyPlaceholder icon={CircleX} isProblem message={t('lentWork.load_failed')} cta={{ message: t('connection.try_again'), action: reload }} />
        ) : (
          <Skeleton shape="block" />
        )}
        <Group>
          <Row label={t('lentWork.lending')} hint={t('lentWork.lending_hint')}>
            <Link to={paths.linkedSettings} className={cssClasses.link}>
              {t('lentWork.lending_link')}
            </Link>
          </Row>
          {overview?.projects.length === 0 && (
            <Row label={t('lentWork.own')} hint={t('lentWork.own_hint')}>
              <Link to={paths.newProject} className={cssClasses.link}>
                {t('lentWork.add_project')}
              </Link>
            </Row>
          )}
        </Group>
      </Page>
    </AppFrame>
  );
}
