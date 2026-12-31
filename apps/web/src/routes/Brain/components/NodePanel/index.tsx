import type { Id, TaskView } from '@orc/contracts';
import { Badge } from 'components/ui/Badge';
import { Button } from 'components/ui/Button';
import { Skeleton } from 'components/ui/Skeleton';
import { useTaskAddress } from 'hooks/useTaskAddress';
import { ArrowLeft } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link, type To } from 'react-router';
import { taskStatus } from 'utils/taskStatus';
import type { GraphNode, Relations } from '../../brain';
import { useBrainNode } from '../../hooks/useBrainNode';
import { SidePanel } from '../SidePanel';
import cssClasses from './NodePanel.scss';

/** A heading with a list that starts short. */
function Part<T>({ title, items, limit, render }: { title: string; items: readonly T[]; limit: number; render: (item: T) => React.ReactElement }) {
  const { t } = useTranslation();
  const [showsAll, setShowsAll] = React.useState(false);
  const hidden = items.length - limit;
  return (
    <section>
      <h4 className={cssClasses.heading}>{title}</h4>
      <ul className={cssClasses.items}>{(showsAll ? items : items.slice(0, limit)).map(render)}</ul>
      {hidden > 0 && (
        <Button kind="ghost" size="sm" className={cssClasses.more} aria-expanded={showsAll} onClick={() => setShowsAll(current => !current)}>
          {showsAll ? t('brain.show_less') : t('brain.show_all', { number: items.length })}
        </Button>
      )}
    </section>
  );
}

function Tasks({ title, ids, tasks }: { title: string; ids: readonly Id[]; tasks: readonly TaskView[] }) {
  const { t } = useTranslation();
  const { linkTo } = useTaskAddress();
  // A task that was removed has nothing left to open.
  const known = ids.flatMap(id => tasks.find(task => task.id === id) ?? []);
  if (known.length === 0) return null;
  return (
    <Part
      title={title}
      items={known}
      limit={5}
      render={task => (
        <li key={task.id} className={cssClasses.task}>
          <Link to={linkTo(task.id)}>{task.title}</Link>
          <span className={cssClasses.note}>{t(`task.status.${taskStatus(task)}`)}</span>
        </li>
      )}
    />
  );
}

/** What only the PC knows about a node: its files and the tasks that changed them. */
function Detail({ projectId, node, version, tasks, touchedBy }: Pick<NodePanel.Props, 'projectId' | 'node' | 'version' | 'tasks' | 'touchedBy'>) {
  const { t } = useTranslation();
  const { detail, error } = useBrainNode(projectId, node.id, version);

  if (!detail) {
    return error ? (
      <p className={cssClasses.note}>{t('brain.panel.failed')}</p>
    ) : (
      <div className={cssClasses.waiting} role="status" aria-label={t('common.loading')}>
        <Skeleton />
        <Skeleton />
        <Skeleton />
      </div>
    );
  }

  const changed = detail.taskIds.filter(id => !touchedBy.includes(id));
  // The list ends at the contract's limit; the node has the real number.
  const missing = node.kind === 'feature' ? node.size - detail.files.length : 0;
  return (
    <>
      <Tasks title={t('brain.panel.tasks')} ids={changed} tasks={tasks} />
      {detail.files.length > 0 && (
        <Part
          title={t('brain.panel.files')}
          items={detail.files}
          limit={8}
          render={path => (
            <li key={path}>
              <code className={cssClasses.path}>{path}</code>
            </li>
          )}
        />
      )}
      {missing > 0 && <p className={cssClasses.note}>{t('brain.panel.more_files', { count: missing })}</p>}
    </>
  );
}

/** Everything about one feature, one skill or the project itself. Give it the node's id as key: another node starts at the top. */
export function NodePanel({ projectId, node, relations, tasks, touchedBy, version, linkTo, isFromSearch, onClose }: NodePanel.Props) {
  const { t } = useTranslation();
  const isRoot = node.kind === 'root';

  const related = (kind: keyof Relations) =>
    relations[kind].length > 0 && (
      <Part
        title={t(`brain.relation.${kind}`)}
        items={relations[kind]}
        limit={8}
        render={other => (
          <li key={other.id}>
            <Link to={linkTo(other.id)}>{other.label}</Link>
          </li>
        )}
      />
    );

  return (
    <SidePanel
      title={node.label}
      kicker={<span className={cssClasses[node.kind]}>{t(`brain.kind.${node.kind}`)}</span>}
      takesFocus
      closeLabel={isFromSearch ? t('brain.panel.to_results') : undefined}
      closeIcon={isFromSearch ? <ArrowLeft size={18} strokeWidth={1.75} /> : undefined}
      onClose={onClose}
    >
      <div className={cssClasses.content}>
        {touchedBy.length > 0 && <Badge tone="accent">{t('brain.touched')}</Badge>}
        <p>{node.description ?? t('brain.panel.no_description')}</p>
        {node.kind !== 'skill' && <p className={cssClasses.note}>{t('brain.files', { count: node.size })}</p>}
        <Tasks title={t('brain.panel.running')} ids={touchedBy} tasks={tasks} />
        {!isRoot && (
          <>
            {related('uses')}
            {related('usedBy')}
            {related('guides')}
            {related('guidedBy')}
            <Detail {...{ projectId, node, version, tasks, touchedBy }} />
          </>
        )}
      </div>
    </SidePanel>
  );
}

export namespace NodePanel {
  export interface Props {
    projectId: Id;
    node: GraphNode;
    relations: Relations;
    /** All tasks of the project, for their titles. */
    tasks: readonly TaskView[];
    /** Running tasks that name the node, see `touchedNodes`. */
    touchedBy: readonly Id[];
    /** Changes when the node's files or tasks may have. */
    version: string;
    linkTo: (nodeId: string) => To;
    /** Closing goes back to the search results. */
    isFromSearch: boolean;
    onClose: () => void;
  }
}
