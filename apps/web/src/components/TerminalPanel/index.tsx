import type { Id, TerminalView } from '@orc/contracts';
import classnames from 'classnames';
import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import { IconButton } from 'components/ui/IconButton';
import { Skeleton } from 'components/ui/Skeleton';
import { useProject } from 'hooks/useLive';
import { useTerminals } from 'hooks/useTerminals';
import { Plus, SquareTerminal, X } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from './TerminalPanel.scss';

const ICON = { size: 14, strokeWidth: 1.75, 'aria-hidden': true } as const;

/** With the engine that works out the screen, which nobody needs before there is a terminal. */
const Screen = React.lazy(() => import('./components/Screen').then(module => ({ default: module.Screen })));

/** The shell of each, with a number where there are several of it. */
const numbered = (terminals: readonly TerminalView[]): { shell: string; number: number }[] => {
  const counts = new Map<string, number>();
  return terminals.map(({ shell }) => {
    const number = (counts.get(shell) ?? 0) + 1;
    counts.set(shell, number);
    return { shell, number };
  });
};

/**
 * The owner's own shells, for the side panel. They belong to the daemon: closing the page or looking at something else
 * ends none. Shows all of the project, also those in the folder of another task, or they would be forgotten.
 */
export function TerminalPanel({ projectId, taskId: ownTaskId }: TerminalPanel.Props) {
  const taskId = ownTaskId ?? null;
  const { t } = useTranslation();
  const { project: data } = useProject(projectId);
  const { terminals, loading, error, isBusy, refetch, open, close, markEnded } = useTerminals(projectId);
  const [chosenId, setChosenId] = React.useState<Id | null>(null);
  const [newId, setNewId] = React.useState<Id | null>(null);
  const chosenTab = React.useRef<HTMLButtonElement>(null);
  const placeId = React.useId();

  const shown = terminals.find(({ id }) => id === chosenId) ?? terminals.findLast(terminal => terminal.taskId === taskId) ?? terminals.at(-1);
  const names = numbered(terminals).map(({ shell, number }) => t(number === 1 ? 'terminal.name' : 'terminal.name_numbered', { shell, number }));

  const openIn = async (folder: Id | null) => {
    const opened = await open(folder);
    if (!opened) return;
    setNewId(opened.id);
    setChosenId(opened.id);
  };

  if (terminals.length === 0) {
    if (error) return <EmptyPlaceholder icon={SquareTerminal} message={t('terminal.failed')} isProblem cta={{ message: t('terminal.again'), action: refetch }} />;
    if (loading) {
      return (
        <div role="status" aria-label={t('terminal.loading')}>
          <Skeleton shape="block" />
        </div>
      );
    }
    return (
      <EmptyPlaceholder
        icon={SquareTerminal}
        title={t('terminal.empty.title')}
        message={t(taskId === null ? 'terminal.empty.of_project' : 'terminal.empty.of_task')}
        cta={{ message: t('terminal.open'), action: () => (isBusy ? undefined : openIn(taskId)) }}
      />
    );
  }

  const title = shown?.taskId && data?.tasks.find(({ id }) => id === shown.taskId)?.title;
  const place = !shown?.taskId ? t('terminal.in_project') : title ? t('terminal.in_task', { title }) : t('terminal.in_some_task');
  return (
    <div className={cssClasses.wrapper}>
      <div className={cssClasses.head}>
        <ul className={cssClasses.tabs} aria-label={t('terminal.tabs')}>
          {terminals.map(({ id }, index) => {
            const isShown = id === shown?.id;
            return (
              <li key={id} className={classnames(cssClasses.tab, { [cssClasses.shown!]: isShown })}>
                <button ref={isShown ? chosenTab : undefined} type="button" className={cssClasses.choose} aria-current={isShown} aria-describedby={isShown ? placeId : undefined} onClick={() => setChosenId(id)}>
                  {names[index]}
                </button>
                <IconButton className={cssClasses.close} label={t('terminal.close', { name: names[index] })} icon={<X {...ICON} />} disabled={isBusy} onClick={() => void close(id)} />
              </li>
            );
          })}
        </ul>
        <IconButton label={t('terminal.new')} icon={<Plus {...ICON} />} disabled={isBusy} onClick={() => void openIn(taskId)} />
      </div>
      <p id={placeId} className={cssClasses.place}>
        {place}
      </p>
      {shown && (
        <React.Suspense fallback={<Skeleton shape="block" />}>
          <Screen
            key={shown.id}
            id={shown.id}
            name={names[terminals.indexOf(shown)]!}
            isNew={shown.id === newId}
            exitCode={shown.exitCode}
            onEnd={exitCode => markEnded(shown.id, exitCode)}
            onGone={() => void refetch()}
            onLeave={() => chosenTab.current?.focus()}
            onAnother={() => void openIn(shown.taskId)}
          />
        </React.Suspense>
      )}
    </div>
  );
}

export namespace TerminalPanel {
  export interface Props {
    projectId: Id;
    /** New ones open in the folder of this task. Without one: in the folder of the project. */
    taskId?: Id | null;
  }
}
