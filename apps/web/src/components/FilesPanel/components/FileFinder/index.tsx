import classnames from 'classnames';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { findFiles, folderOf, nameOf } from 'utils/fileTree';
import { FileIcon } from 'components/FileIcon';
import cssClasses from './FileFinder.scss';

const MAX_FOUND = 60;

/** "Go to file": a field over all files, whose findings take the place of `children` while something is typed. */
export function FileFinder({ paths, areaRef, onOpen, onRest, onPoint, children }: FileFinder.Props) {
  const { t } = useTranslation();
  const [typed, setTyped] = React.useState('');
  const [chosen, setChosen] = React.useState(0);
  const id = React.useId();
  // The field stays quick while a large project is looked through.
  const query = React.useDeferredValue(typed);
  const found = React.useMemo(() => findFiles(paths, query, MAX_FOUND), [paths, query]);
  const isOpen = typed.trim() !== '';
  const at = Math.min(chosen, found.paths.length - 1);
  const list = React.useRef<HTMLUListElement>(null);
  const rested = isOpen ? (found.paths[at] ?? null) : null;
  const rest = React.useEffectEvent((path: string | null) => onRest(path));
  React.useEffect(() => {
    rest(rested);
    return () => rest(null);
  }, [rested]);

  React.useEffect(() => {
    list.current?.children[at]?.scrollIntoView?.({ block: 'nearest' });
  }, [at]);

  const type = (text: string) => {
    setTyped(text);
    setChosen(0);
  };
  const open = (path: string | undefined, line: number | null) => {
    if (path === undefined) return;
    onOpen(path, line);
    type('');
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!isOpen || event.nativeEvent.isComposing) return;
    const moves: Record<string, () => void> = {
      ArrowDown: () => setChosen(Math.min(at + 1, found.paths.length - 1)),
      ArrowUp: () => setChosen(Math.max(at - 1, 0)),
      Enter: () => {
        // What is on screen can still be that of the letters before.
        const now = query === typed ? found : findFiles(paths, typed, MAX_FOUND);
        open(now.paths[query === typed ? at : 0], now.line);
      },
      Escape: () => type(''),
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    event.stopPropagation();
    move();
  };

  return (
    <>
      <input
        className={cssClasses.field}
        type="text"
        role="combobox"
        value={typed}
        placeholder={t('files.find')}
        aria-label={t('files.find')}
        aria-expanded={isOpen}
        aria-controls={isOpen ? `${id}-list` : undefined}
        aria-activedescendant={isOpen && at >= 0 ? `${id}-${at}` : undefined}
        aria-autocomplete="list"
        autoComplete="off"
        spellCheck={false}
        onChange={event => type(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div ref={areaRef} className={cssClasses.area}>
        {isOpen ? (
          <>
            <ul ref={list} id={`${id}-list`} className={cssClasses.list} role="listbox" aria-label={t('files.found')}>
              {found.paths.map((path, index) => (
                <li
                  key={path}
                  id={`${id}-${index}`}
                  className={classnames(cssClasses.entry, index === at && cssClasses.at)}
                  role="option"
                  aria-selected={index === at}
                  title={path}
                  // The field keeps the focus.
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => open(path, found.line)}
                  onPointerEnter={event => event.pointerType === 'mouse' && onRest(path)}
                  onContextMenu={() => onPoint(path)}
                >
                  <FileIcon path={path} />
                  <span className={cssClasses.name}>{nameOf(path)}</span>
                  <span className={cssClasses.folder}>{folderOf(path)}</span>
                </li>
              ))}
            </ul>
            <p className={found.paths.length === 0 ? cssClasses.none : cssClasses.unseen} role="status">
              {found.paths.length === 0 ? t('files.none_found') : t('files.number_found', { count: found.paths.length })}
            </p>
          </>
        ) : (
          children
        )}
      </div>
    </>
  );
}

export namespace FileFinder {
  export interface Props {
    paths: readonly string[];
    /** Of what is below the field. */
    areaRef: React.Ref<HTMLDivElement>;
    onOpen: (path: string, line: number | null) => void;
    /** The pointer or the keys are at this file, or at none. */
    onRest: (path: string | null) => void;
    /** A right click on it. */
    onPoint: (path: string) => void;
    /** What is there while nothing is typed. */
    children: React.ReactNode;
  }
}
