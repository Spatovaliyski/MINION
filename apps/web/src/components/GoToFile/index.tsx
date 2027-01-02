import type { Id } from '@orc/contracts';
import { FileIcon } from 'components/FileIcon';
import { SearchBox } from 'components/SearchBox';
import { Dialog } from 'components/ui/Dialog';
import { useFilePeek } from 'hooks/useFilePeek';
import { useFilesPlace } from 'hooks/useFilesPlace';
import { useShortcuts, type FilesKey } from 'hooks/useShortcuts';
import { useSidePanel } from 'hooks/useSidePanel';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { ProjectsService } from 'services/Projects';
import { deskOf } from 'utils/fileDesk';
import { findFiles, folderOf, nameOf } from 'utils/fileTree';

const MAX_FOUND = 60;
const NOTHING: readonly string[] = [];

/** All files of this desk. Those it has are there at once, and are read again behind that. */
const useFileList = (projectId: Id, taskId: Id | null) => {
  const [service] = React.useState(() => new ProjectsService());
  const desk = deskOf(projectId, taskId);
  const { tree, recent } = React.useSyncExternalStore(desk.subscribe, desk.read);
  const [isFailed, setIsFailed] = React.useState(false);

  React.useEffect(() => {
    const request = desk.askTree();
    service.files(projectId, taskId ?? undefined).then(
      found => desk.takeTree(request, found),
      () => setIsFailed(true),
    );
  }, [service, desk, projectId, taskId]);

  return { desk, paths: tree?.paths ?? null, recent, isFailed };
};

/** What was open lately, and then the others in their order. */
const withoutQuery = (paths: readonly string[], recent: readonly string[]): string[] => {
  const there = new Set(paths);
  const first = recent.filter(path => there.has(path));
  const known = new Set(first);
  return [...first, ...paths.slice(0, MAX_FOUND + first.length).filter(path => !known.has(path))].slice(0, MAX_FOUND);
};

function Finder({ projectId, taskId, onOpen }: { projectId: Id; taskId: Id | null; onOpen: (path: string, line: number | null) => void }) {
  const { t } = useTranslation();
  const { paths, recent, isFailed } = useFileList(projectId, taskId);
  const peek = useFilePeek(projectId, taskId);
  const [typed, setTyped] = React.useState('');
  // The field stays quick while a large project is looked through.
  const query = React.useDeferredValue(typed);
  const all = paths ?? NOTHING;
  const found = React.useMemo(() => (query.trim() === '' ? { paths: withoutQuery(all, recent), line: null } : findFiles(all, query, MAX_FOUND)), [all, recent, query]);
  const results = React.useMemo(
    () => found.paths.map(path => ({ id: path, label: nameOf(path), hint: folderOf(path), title: path, icon: <FileIcon path={path} /> })),
    [found.paths],
  );

  const run = (path: string | null) => {
    // What is on screen can still be that of the letters before.
    const now = query === typed ? { path, line: found.line } : { path: findFiles(all, typed, 1).paths[0], line: findFiles(all, typed, 1).line };
    if (now.path) onOpen(now.path, now.line);
  };
  const status = paths === null ? t(isFailed ? 'files.failed' : 'files.loading') : found.paths.length === 0 ? t('files.none_found') : null;

  return <SearchBox label={t('files.go.field')} listLabel={t('files.found')} query={typed} results={results} status={status} onQuery={setTyped} onRun={run} onRest={peek} />;
}

/** The keys for the files of the project on screen: Ctrl+P goes to one by its name, and Ctrl+Shift+F searches in all of them. */
export function GoToFile({ projectId, taskId: ownTaskId = null }: GoToFile.Props) {
  const { t } = useTranslation();
  const { taskId } = useFilesPlace(projectId, ownTaskId);
  const shortcuts = useShortcuts();
  const sidePanel = useSidePanel();
  const [isOpen, setIsOpen] = React.useState(false);

  const onKey = React.useEffectEvent((key: FilesKey) => {
    // In a narrow window the side panel is a dialog too. Any other may hold a decision, or text that isn't saved.
    const own = (isOpen ? 1 : 0) + (sidePanel && !sidePanel.isColumn && sidePanel.shown !== null ? 1 : 0);
    if (document.querySelectorAll('dialog[open]').length > own) return;
    if (key === 'file') return setIsOpen(!isOpen);
    setIsOpen(false);
    deskOf(projectId, taskId).askSearch();
    sidePanel?.open('files');
  });
  React.useEffect(() => {
    shortcuts?.takeFileKeys(key => onKey(key));
    return () => shortcuts?.takeFileKeys(null);
  }, [shortcuts]);

  return (
    <Dialog open={isOpen} title={t('files.find')} onClose={() => setIsOpen(false)}>
      <Finder
        projectId={projectId}
        taskId={taskId}
        onOpen={(path, line) => {
          setIsOpen(false);
          deskOf(projectId, taskId).show(path, line, true);
          sidePanel?.open('files');
        }}
      />
    </Dialog>
  );
}

export namespace GoToFile {
  export interface Props {
    projectId: Id;
    /** The task that the page is about. One in the address counts more. */
    taskId?: Id | null;
  }
}
