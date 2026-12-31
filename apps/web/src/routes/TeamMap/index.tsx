import classnames from 'classnames';
import { Switch } from 'components/ui/Switch';
import { useOverview } from 'hooks/useLive';
import { useMediaQuery } from 'hooks/useMediaQuery';
import { useLiveSystem } from 'hooks/useSystem';
import { AppFrame } from 'layouts/AppFrame';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router';
import { ProjectMap } from './components/ProjectMap';
import cssClasses from './TeamMap.scss';

const ALL_PARAM = 'all';
// Keep in sync with $breakpoint-compact in styles/variables.scss.
const DESKTOP_QUERY = '(min-width: 960px)';

/** Who reports to whom and who works right now, for one project or for all of them. */
export function TeamMap() {
  const { t } = useTranslation();
  const { projectId = '' } = useParams<{ projectId: string }>();
  const [params, setParams] = useSearchParams();
  const projects = useOverview()?.projects ?? [];
  const worker = useLiveSystem()?.slots.worker;
  const project = projects.find(row => row.id === projectId);
  const canShowAll = projects.length > 1;
  const showsAll = canShowAll && params.has(ALL_PARAM);
  const shown = showsAll ? projects.map(row => row.id) : [projectId];
  const isDesktop = useMediaQuery(DESKTOP_QUERY);

  const setShowsAll = (isOn: boolean) =>
    setParams(
      current => {
        const next = new URLSearchParams(current);
        if (isOn) next.set(ALL_PARAM, '1');
        else next.delete(ALL_PARAM);
        return next;
      },
      { replace: true },
    );

  const slots = worker && { used: worker.inUse, total: worker.total };
  const name = showsAll ? t('teamMap.all') : project?.name;
  // At the end of the page's header the label comes first, and the switch ends at the page's edge.
  const allSwitch = canShowAll && <Switch label={t('teamMap.all')} isLabelFirst={isDesktop} checked={showsAll} onChange={setShowsAll} />;

  return (
    <AppFrame
      title={t('teamMap.title')}
      subtitle={slots && name ? t('teamMap.subtitle', { name, ...slots }) : name}
      description={slots && t('teamMap.slots', slots)}
      actions={isDesktop && allSwitch}
      projectId={projectId}
      isFullWidth
    >
      <div className={classnames(cssClasses.page, !isDesktop && canShowAll && cssClasses['with-switch'])}>
        {/* In the top bar of a phone it would leave no room for the line under the title. */}
        {!isDesktop && allSwitch}
        <div className={cssClasses.maps}>
          {shown.map((id, index) => (
            <ProjectMap key={id} projectId={id} showName={showsAll} showsLegend={index === 0} isCompact={!isDesktop} />
          ))}
        </div>
      </div>
    </AppFrame>
  );
}
