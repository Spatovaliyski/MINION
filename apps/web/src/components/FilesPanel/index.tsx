import type { Id } from '@orc/contracts';
import classnames from 'classnames';
import { Button } from 'components/ui/Button';
import { IconButton } from 'components/ui/IconButton';
import { Skeleton } from 'components/ui/Skeleton';
import { useFileDesk } from 'hooks/useFileDesk';
import { useProject } from 'hooks/useLive';
import { useTaskAddress } from 'hooks/useTaskAddress';
import { ListCollapse, RefreshCw } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { foldersAbove, foldersOf, rowsOf } from 'utils/fileTree';
import { isMacLike } from 'utils/shortcuts';
import { FileFinder } from './components/FileFinder';
import { FileTabs } from './components/FileTabs';
import { FileTree } from './components/FileTree';
import { OpenedFile } from './components/OpenedFile';
import cssClasses from './FilesPanel.scss';

const ICON = { size: 14, strokeWidth: 1.75, 'aria-hidden': true } as const;
const NOTHING: readonly string[] = [];

/** As uneven as the names it stands for. The panel keeps no room at its edges, so this does. */
function TreeLoading() {
  return (
    <div className={cssClasses.loading}>
      {[0, 1, 2, 3, 4, 5].map(line => (
        <Skeleton key={line} />
      ))}
    </div>
  );
}

function Files({ projectId, taskId, occasion, isAgentHere, about }: { projectId: Id; taskId: Id | null; occasion: string; isAgentHere: boolean; about: (isFolder: boolean) => string }) {
  const { t } = useTranslation();
  const files = useFileDesk(projectId, taskId, occasion);
  const { state, desk, loading, error, refetch } = files;
  const { tree, open, cursor, shown, isTreeInFront, places } = state;
  const field = React.useRef<HTMLInputElement>(null);
  const paths = tree?.paths ?? NOTHING;
  const folders = React.useMemo(() => foldersOf(paths), [paths]);
  const rows = React.useMemo(() => rowsOf(folders, open), [folders, open]);
  const changed = React.useMemo(() => new Set(tree?.changed), [tree]);
  const changedFolders = React.useMemo(() => new Set([...changed].flatMap(foldersAbove)), [changed]);
  const current = state.files.find(({ path }) => path === shown);

  const onKeyDown = (event: React.KeyboardEvent) => {
    const isCommand = isMacLike() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (!isCommand || event.altKey || event.shiftKey || event.code !== 'KeyP') return;
    // The browser would print.
    event.preventDefault();
    desk.change({ isTreeInFront: true });
    // Without room for both it is only now on its way to the screen.
    requestAnimationFrame(() => field.current?.select());
  };

  return (
    <div className={cssClasses.wrapper} onKeyDown={onKeyDown}>
      <div className={classnames(cssClasses.split, isTreeInFront || !current ? cssClasses.treeInFront : cssClasses.fileInFront)}>
        <section className={cssClasses.side} aria-label={t('files.list')}>
          <div className={cssClasses.head}>
            <p className={cssClasses.about}>{tree && about(tree.source === 'folder')}</p>
            <IconButton label={t('files.collapse')} icon={<ListCollapse {...ICON} />} disabled={open.size === 0} onClick={() => desk.change({ open: new Set() })} />
            <IconButton label={t('files.refresh')} icon={<RefreshCw {...ICON} />} disabled={loading} onClick={refetch} />
          </div>
          {error && <p className={cssClasses.note}>{t(error === 'not_found' ? 'files.not_found' : 'files.failed')}</p>}
          {!tree && !error && (
            <div role="status" aria-label={t('files.loading')}>
              <TreeLoading />
            </div>
          )}
          {tree && paths.length === 0 && <p className={cssClasses.note}>{t('files.empty')}</p>}
          {tree && paths.length > 0 && (
            <FileFinder paths={paths} fieldRef={field} onOpen={(path, line) => desk.show(path, line)}>
              <FileTree
                rows={rows}
                label={t('files.list')}
                cursor={cursor}
                shown={shown}
                changed={changed}
                changedFolders={changedFolders}
                onCursor={path => desk.change({ cursor: path })}
                onToggle={(folder, isOpen) => desk.toggle(folder, isOpen)}
                onOpen={path => desk.show(path)}
              />
            </FileFinder>
          )}
          {tree?.isCut && <p className={cssClasses.note}>{t('files.cut_tree', { number: paths.length })}</p>}
        </section>
        <section className={cssClasses.main} aria-label={t('files.opened')}>
          {current ? (
            <>
              <FileTabs files={state.files} shown={shown} onShow={path => desk.show(path)} onClose={files.close} onTree={() => desk.change({ isTreeInFront: true })} />
              {places && (
                <div className={cssClasses.places}>
                  <p>{t('files.places', { name: places.name })}</p>
                  <ul>
                    {places.places.map(({ path, line, container }) => (
                      <li key={`${path} ${line}`}>
                        <button type="button" className={cssClasses.place} onClick={() => desk.show(path, line)}>
                          {container ? `${container} · ` : ''}
                          {path}:{line}
                        </button>
                      </li>
                    ))}
                  </ul>
                  <Button kind="ghost" size="sm" onClick={() => desk.change({ places: null })}>
                    {t('common.close')}
                  </Button>
                </div>
              )}
              <OpenedFile open={current} files={files} isAgentHere={isAgentHere} />
            </>
          ) : (
            <p className={cssClasses.hint}>{t('files.choose')}</p>
          )}
        </section>
      </div>
    </div>
  );
}

/**
 * The files of a project, for the side panel: a tree, and beside or behind it those that are open. With the work of the task that is
 * open, or else the project's own folder, which only the PC sees, or its base branch.
 */
export function FilesPanel({ projectId, taskId: ownTaskId = null }: FilesPanel.Props) {
  const { t } = useTranslation();
  const { project: data } = useProject(projectId);
  const address = useTaskAddress();
  if (!data) return <TreeLoading />;
  const wanted = address.taskId ?? ownTaskId;
  // One that has not begun, or whose files are on another computer, has nothing to look at here.
  const task = data.tasks.find(({ id, worktree, headSha, machineId }) => id === wanted && (machineId ?? null) === null && (worktree !== null || headSha !== null));
  const taskId = task?.id ?? null;
  // The Manager only reads. An agent without a team works in the project's own folder.
  const isAgentHere = (task !== undefined || data.project.mode === 'direct') && data.sessions.some(session => session.taskId === taskId && session.runningTurn !== null);

  return (
    <Files
      key={`${projectId} ${taskId}`}
      projectId={projectId}
      taskId={taskId}
      // An agent that has just finished leaves other files, and a task that is being checked can't be changed.
      occasion={`${task?.state} ${isAgentHere}`}
      isAgentHere={isAgentHere}
      about={isFolder => (task ? t('files.of_task', { title: task.title }) : t(isFolder ? 'files.of_folder' : 'files.of_base', { branch: data.project.baseBranch }))}
    />
  );
}

export namespace FilesPanel {
  export interface Props {
    projectId: Id;
    /** The task that the page is about. One in the address counts more. */
    taskId?: Id | null;
  }
}
