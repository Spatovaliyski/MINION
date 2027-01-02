import type { Id } from '@orc/contracts';
import classnames from 'classnames';
import { Button } from 'components/ui/Button';
import { IconButton } from 'components/ui/IconButton';
import { Skeleton } from 'components/ui/Skeleton';
import { Menu } from 'components/ui/Menu';
import { useFileDesk } from 'hooks/useFileDesk';
import { useFilePeek } from 'hooks/useFilePeek';
import { useFilesPlace } from 'hooks/useFilesPlace';
import { useLate } from 'hooks/useLate';
import { FilePlus, FolderTree, ListCollapse, Pencil, RefreshCw, Search } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { OpenFile } from 'utils/fileDesk';
import { folderOf, foldersAbove, foldersOf, nameOf, rowsOf } from 'utils/fileTree';
import { useCodeEditor } from './components/CodeEditor/useCodeEditor';
import { FileFinder } from './components/FileFinder';
import { FileTabs } from './components/FileTabs';
import { FileTree } from './components/FileTree';
import { NameDialog } from './components/NameDialog';
import { OpenedFile } from './components/OpenedFile';
import { SearchInFiles } from './components/SearchInFiles';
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

/**
 * What to show of `files`: the one in front, or while there is nothing to show of it yet the one that was shown before. Null when
 * there is neither.
 */
const useSteadyFile = (files: readonly OpenFile[], current: OpenFile | undefined, hasEditor: boolean): { file: OpenFile | null; isWaiting: boolean } => {
  const [kept, setKept] = React.useState<OpenFile | null>(null);
  const isReady = current !== undefined && (current.error !== null || (current.file !== null && (hasEditor || current.file.hidden !== null)));
  // Adjusted during render, so that nothing else is on screen in between.
  if (isReady && kept !== current) setKept(current);
  if (isReady || !current) return { file: current ?? null, isWaiting: false };
  // It can be closed by now. One that is read anew from the start has no text for a moment.
  const before = files.find(({ path }) => path === kept?.path);
  return { file: before?.file ? before : before ? kept : null, isWaiting: true };
};

function Files({ projectId, taskId, occasion, isAgentHere, about }: { projectId: Id; taskId: Id | null; occasion: string; isAgentHere: boolean; about: (isFolder: boolean) => string }) {
  const { t } = useTranslation();
  const files = useFileDesk(projectId, taskId, occasion);
  const { state, desk, loading, error, refetch } = files;
  const { tree, open, cursor, shown, side, search, isTreeInFront, places } = state;
  const area = React.useRef<HTMLDivElement>(null);
  const [ask, setAsk] = React.useState<NameDialog.Ask | null>(null);
  const peek = useFilePeek(projectId, taskId);
  const Editor = useCodeEditor();
  const paths = tree?.paths ?? NOTHING;
  const folders = React.useMemo(() => foldersOf(paths), [paths]);
  const rows = React.useMemo(() => rowsOf(folders, open), [folders, open]);
  const changed = React.useMemo(() => new Set(tree?.changed), [tree]);
  const changedFolders = React.useMemo(() => new Set([...changed].flatMap(foldersAbove)), [changed]);
  const current = state.files.find(({ path }) => path === shown);

  const steady = useSteadyFile(state.files, current, Editor !== null);
  const isLate = useLate(steady.isWaiting ? shown : null);
  const isSearch = side === 'search';
  const hasFiles = paths.length > 0;
  const canChange = tree?.canChange === true;
  // A file that was renamed or is gone is no place for a new one.
  const pointed = cursor === null ? undefined : rows.find(({ path }) => path === cursor);
  const folder = !pointed ? '' : pointed.kind === 'folder' ? pointed.path : folderOf(pointed.path);
  const readAgain = () => {
    if (isSearch && search.found) desk.search({ found: { ...search.found, isOld: true } });
    refetch();
  };
  const rename = (path: string) => setAsk({ kind: 'rename', path });

  return (
    <div className={cssClasses.wrapper}>
      <div className={classnames(cssClasses.split, isTreeInFront || !current ? cssClasses.treeInFront : cssClasses.fileInFront)}>
        <section className={cssClasses.side} aria-label={t('files.list')}>
          <div className={cssClasses.head}>
            <p className={cssClasses.about}>{tree && about(tree.source === 'folder')}</p>
            {canChange && !isSearch && (
              <Menu
                // It looks for the area below when it appears.
                key={String(hasFiles)}
                label={t('files.actions')}
                trigger={<FilePlus {...ICON} />}
                contextRef={area}
                items={[
                  {
                    id: 'make',
                    label: folder === '' ? t('files.make.title') : t('files.make.in', { name: nameOf(folder) }),
                    icon: <FilePlus {...ICON} />,
                    onSelect: () => setAsk({ kind: 'make', folder }),
                  },
                  ...(pointed ? [{ id: 'rename', label: t('files.rename.title', { name: pointed.name }), icon: <Pencil {...ICON} />, onSelect: () => rename(pointed.path) }] : []),
                ]}
              />
            )}
            {isSearch ? (
              <IconButton label={t('files.search.leave')} icon={<FolderTree {...ICON} />} onClick={() => desk.change({ side: 'tree' })} />
            ) : (
              <>
                <IconButton label={t('files.search.title')} icon={<Search {...ICON} />} onClick={() => desk.askSearch()} />
                <IconButton label={t('files.collapse')} icon={<ListCollapse {...ICON} />} disabled={open.size === 0} onClick={() => desk.change({ open: new Set() })} />
              </>
            )}
            <IconButton label={t('files.refresh')} icon={<RefreshCw {...ICON} />} disabled={loading} onClick={readAgain} />
          </div>
          {error && <p className={cssClasses.note}>{t(error === 'not_found' ? 'files.not_found' : 'files.failed')}</p>}
          {!isSearch && !tree && !error && (
            <div role="status" aria-label={t('files.loading')}>
              <TreeLoading />
            </div>
          )}
          {isSearch && <SearchInFiles projectId={projectId} taskId={taskId} desk={desk} search={search} />}
          {!isSearch && tree && !hasFiles && <p className={cssClasses.note}>{t('files.empty')}</p>}
          {!isSearch && hasFiles && (
            <FileFinder paths={paths} areaRef={area} onOpen={(path, line) => desk.show(path, line, true)} onRest={peek} onPoint={path => desk.point(path)}>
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
                onRest={peek}
                onRename={canChange ? rename : undefined}
              />
            </FileFinder>
          )}
          {!isSearch && tree?.isCut && <p className={cssClasses.note}>{t('files.cut_tree', { number: paths.length })}</p>}
        </section>
        <section className={cssClasses.main} aria-label={t('files.opened')}>
          {current ? (
            <>
              <FileTabs files={state.files} shown={shown} isLate={isLate} isSearch={isSearch} onShow={path => desk.show(path)} onClose={files.close} onTree={() => desk.change({ isTreeInFront: true })} />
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
              {steady.file && (
                // What is typed must not go into a file that is about to leave.
                <div className={cssClasses.file} inert={steady.isWaiting} aria-busy={steady.isWaiting}>
                  <OpenedFile open={steady.file} files={files} isAgentHere={isAgentHere} Editor={Editor} />
                </div>
              )}
            </>
          ) : (
            <p className={cssClasses.hint}>{t('files.choose')}</p>
          )}
        </section>
      </div>
      {ask && <NameDialog ask={ask} onDone={name => (ask.kind === 'make' ? files.make(name) : files.rename(ask.path, name))} onClose={() => setAsk(null)} />}
    </div>
  );
}

/**
 * The files of a project, for the side panel: a tree, and beside or behind it those that are open. With the work of the task that is
 * open, or else the project's own folder, which only the PC sees, or its base branch.
 */
export function FilesPanel({ projectId, taskId: ownTaskId = null }: FilesPanel.Props) {
  const { t } = useTranslation();
  const { data, task, taskId } = useFilesPlace(projectId, ownTaskId);
  if (!data) return <TreeLoading />;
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
