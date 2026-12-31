import type { BrainStatus, Id, ProjectGraph as ProjectGraphData } from '@orc/contracts';
import classnames from 'classnames';
import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import type { ProjectGraph as MapView } from 'components/ProjectGraph';
import { OVER_MAP } from 'components/ProjectGraph/overlays';
import { Button } from 'components/ui/Button';
import { SegmentedControl } from 'components/ui/SegmentedControl';
import { Spinner } from 'components/ui/Spinner';
import { StatusDot } from 'components/ui/StatusDot';
import { TextField } from 'components/ui/TextField';
import { useBrainStatus, useProject } from 'hooks/useLive';
import { useMediaQuery } from 'hooks/useMediaQuery';
import { AppFrame } from 'layouts/AppFrame';
import { CircleX, Database, RefreshCw, Waypoints } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { describeBrainStatus } from 'utils/brainStatus';
import type { ProjectData } from 'utils/liveViews';
import { byLabel, findNodes, relationsOf, touchedNodes } from './brain';
import cssClasses from './Brain.scss';
import { Controls } from './components/Controls';
import { FirstIndex } from './components/FirstIndex';
import { NodeList, rowId } from './components/NodeList';
import { NodePanel } from './components/NodePanel';
import { Notices } from './components/Notices';
import { SidePanel } from './components/SidePanel';
import { useBrainPreferences } from './hooks/useBrainPreferences';
import { useFileSearch } from './hooks/useFileSearch';
import { useFullscreen } from './hooks/useFullscreen';
import { useNodeAddress } from './hooks/useNodeAddress';
import { useProjectBrain } from './hooks/useProjectBrain';

// The renderer is loaded when a map is shown for the first time, so no other page pays for it.
const ProjectGraph = React.lazy(() => import('components/ProjectGraph').then(module => ({ default: module.ProjectGraph })));

// Keep in sync with $breakpoint-compact, where the panel moves from the side to the bottom.
const SIDE_QUERY = '(min-width: 960px)';
/** The route takes 500 characters. Nobody types that many on purpose. */
const MAX_QUERY = 200;
const VIEWS = ['map', 'list'] as const;

function Legend({ counts, touched }: { counts: ProjectGraphData['counts']; touched: number }) {
  const { t } = useTranslation();
  return (
    <ul className={cssClasses.legend} {...OVER_MAP}>
      <li className={cssClasses.skill}>
        {t('brain.group.skill')} <span>{counts.skills}</span>
      </li>
      <li className={cssClasses.feature}>
        {t('brain.group.feature')} <span>{counts.features}</span>
      </li>
      {touched > 0 && <li className={cssClasses.live}>{t('brain.legend_touched', { count: touched })}</li>}
    </ul>
  );
}

function Brain({ data, status }: { data: ProjectData; status: BrainStatus }) {
  const { t } = useTranslation();
  const projectId = data.project.id;
  const { graph, loading, error, retry, isStarting, reindex } = useProjectBrain(projectId, status);
  const preferences = useBrainPreferences();
  const { nodeId, linkTo, choose } = useNodeAddress();
  const [query, setQuery] = React.useState('');
  const files = useFileSearch(projectId, query);
  const [mapStatus, setMapStatus] = React.useState<MapView.Status | null>(null);
  const page = React.useRef<HTMLDivElement>(null);
  const map = React.useRef<MapView.Handle>(null);
  const fullscreen = useFullscreen(page);
  const hasSide = useMediaQuery(SIDE_QUERY);

  const relations = React.useMemo(() => graph && relationsOf(graph), [graph]);
  const touched = React.useMemo(() => (graph ? touchedNodes(graph, data.tasks) : new Map<string, Id[]>()), [graph, data.tasks]);
  const active = React.useMemo(() => [...touched.keys()], [touched]);
  const isSearching = query.trim() !== '';
  const found = React.useMemo(() => (graph && isSearching ? findNodes(graph, query) : []), [graph, isSearching, query]);
  // Without a match, dimming everything would look like a broken map.
  const highlight = React.useMemo(() => (found.length > 0 ? found.map(node => node.id) : null), [found]);

  const node = graph?.nodes.find(row => row.id === nodeId) ?? null;
  const cannotDraw = mapStatus?.renderer === 'none';
  const view = cannotDraw ? 'list' : preferences.view;
  const hasContent = graph !== null && graph.nodes.some(row => row.kind !== 'root');
  const isMap = hasContent && view === 'map';
  const hasPanel = node !== null || (isMap && isSearching);
  // Commits of tasks change which tasks a node lists; a new index changes everything.
  const version = React.useMemo(() => [status.indexedAt, ...data.tasks.map(task => task.headSha)].join(), [status.indexedAt, data.tasks]);

  const { tone, text } = describeBrainStatus(status);
  const stateText = t(...text);

  const close = () => {
    // The button that had the keyboard goes away with the panel.
    if (view === 'list' && node) document.getElementById(rowId(node.id))?.focus();
    else if (!isSearching) map.current?.focus();
    choose(null);
  };

  const clearSearch = () => {
    map.current?.focus();
    setQuery('');
  };

  const list = graph && relations && (
    <NodeList
      nodes={isSearching ? found : [...graph.nodes].sort(byLabel)}
      relations={relations}
      touched={touched}
      selectedId={node?.id ?? null}
      linkTo={linkTo}
      files={isSearching ? files : undefined}
      isCompact={isMap}
    />
  );

  const content = () => {
    if (!graph && error) return <EmptyPlaceholder icon={CircleX} isProblem className={cssClasses.fill} message={t('brain.failed_load')} cta={{ message: t('brain.try_again'), action: retry }} />;
    if (!graph && loading && status.indexedAt !== null) {
      return (
        <div className={cssClasses.center}>
          <Spinner label={t('brain.loading')} />
        </div>
      );
    }
    if (!graph) return <FirstIndex project={data.project.name} status={status} isStarting={isStarting} onStart={() => void reindex()} />;
    if (!hasContent) return <EmptyPlaceholder icon={Waypoints} className={cssClasses.fill} message={t('brain.empty', { project: data.project.name })} />;
    if (!isMap) return <div className={classnames(cssClasses.list, hasPanel && cssClasses['with-panel'])}>{list}</div>;
    return (
      <>
        <React.Suspense
          fallback={
            <div className={cssClasses.center}>
              <Spinner label={t('brain.loading')} />
            </div>
          }
        >
          <ProjectGraph
            projectId={projectId}
            graph={graph}
            label={t('brain.map', { project: data.project.name })}
            selectedId={node?.id ?? null}
            highlight={highlight}
            active={active}
            covered={hasPanel ? (hasSide ? 'right' : 'bottom') : 'nothing'}
            showLabels={preferences.showLabels}
            paused={preferences.paused}
            drift={preferences.drift}
            handle={map}
            onSelect={choose}
            onStatus={setMapStatus}
          />
        </React.Suspense>
        {mapStatus?.layout === 'running' && (
          <p className={cssClasses.arranging} role="status">
            <Spinner size="sm" />
            {t('brain.arranging')}
          </p>
        )}
        {/* On a phone the panel needs their room, and a covered button must not get the keyboard. */}
        {(hasSide || !hasPanel) && (
          <Controls
            map={map}
            isBesidePanel={hasPanel}
            canMove={mapStatus?.renderer === 'webgl' && !mapStatus.reducedMotion}
            preferences={preferences}
            fullscreen={fullscreen}
          />
        )}
        {!hasPanel && <Legend counts={graph.counts} touched={touched.size} />}
      </>
    );
  };

  return (
    <div ref={page} className={cssClasses.page}>
      {graph && (
        <div className={cssClasses.toolbar}>
          {!cannotDraw && (
            <SegmentedControl
              label={t('brain.view.label')}
              options={VIEWS.map(value => ({ value, label: t(`brain.view.${value}`) }))}
              value={view}
              onChange={value => preferences.change({ view: value })}
            />
          )}
          <TextField
            label={t('brain.search.label', { project: data.project.name })}
            hideLabel
            className={cssClasses.search}
            type="search"
            placeholder={t('brain.search.placeholder')}
            maxLength={MAX_QUERY}
            value={query}
            onChange={event => {
              setQuery(event.target.value);
              // Results take the place of what was open.
              choose(null);
            }}
          />
          <p className={cssClasses.hidden} role="status">
            {isSearching && files.hits && !files.loading && t('brain.search.found', { nodes: found.length, files: files.hits.length })}
          </p>
        </div>
      )}
      {graph && <Notices status={status} />}
      {cannotDraw && <p className={cssClasses.note}>{t('brain.no_map')}</p>}
      {isMap && mapStatus?.renderer === 'static' && <p className={cssClasses.note}>{t('brain.still')}</p>}
      <section className={cssClasses.stage} aria-label={t('brain.heading')}>
        {/* Before the map, so the keyboard gets from the search to the results at once. */}
        {hasPanel &&
          (node && relations ? (
            <NodePanel
              key={node.id}
              projectId={projectId}
              node={node}
              relations={relations.get(node.id)!}
              tasks={data.tasks}
              touchedBy={touched.get(node.id) ?? []}
              version={version}
              linkTo={linkTo}
              isFromSearch={isMap && isSearching}
              onClose={close}
            />
          ) : (
            <SidePanel title={t('brain.search.results')} closeLabel={t('brain.search.clear')} onClose={clearSearch}>
              {list}
            </SidePanel>
          ))}
        <header className={cssClasses.header} {...OVER_MAP}>
          <h2 className={cssClasses.title}>
            <StatusDot tone={tone} label={stateText} />
            {t('brain.heading')}
          </h2>
          {graph && (
            <p className={cssClasses.counts}>
              {(['features', 'skills', 'links'] as const).map(kind => t(`brain.${kind}`, { count: graph.counts[kind] })).join(' · ')}
            </p>
          )}
        </header>
        {content()}
      </section>
      {graph && (
        <footer className={cssClasses.footer}>
          <span className={cssClasses.amount}>
            <Database size={14} strokeWidth={1.75} aria-hidden />
            {t('brain.files', { count: graph.counts.files })} · {t('brain.symbols', { count: graph.counts.symbols })}
          </span>
          <span role="status">{stateText}</span>
          <Button kind="ghost" size="sm" icon={<RefreshCw size={14} strokeWidth={1.75} aria-hidden />} loading={isStarting || status.state === 'indexing'} onClick={() => void reindex()}>
            {t('brain.reindex')}
          </Button>
        </footer>
      )}
    </div>
  );
}

function Loaded({ projectId }: { projectId: Id }) {
  const { t } = useTranslation();
  const { project: data, error } = useProject(projectId);
  const { status } = useBrainStatus(projectId);

  return (
    <AppFrame title={data ? t('brain.title', { project: data.project.name }) : t('brain.title_loading')} description={data && t('brain.description')} projectId={error ? undefined : projectId} isFullWidth>
      {data && status ? (
        <Brain data={data} status={status} />
      ) : error ? (
        <EmptyPlaceholder icon={CircleX} isProblem message={t(error === 'not_found' ? 'brain.not_found' : 'brain.failed_project')} />
      ) : (
        <div className={cssClasses.center}>
          <Spinner label={t('common.loading')} />
        </div>
      )}
    </AppFrame>
  );
}

/** What the project consists of: its features and skills as a map or a list, always current. */
export function BrainPage() {
  const { projectId = '' } = useParams<{ projectId: string }>();
  // Another project starts with its own map, search and panel.
  return <Loaded key={projectId} projectId={projectId} />;
}
