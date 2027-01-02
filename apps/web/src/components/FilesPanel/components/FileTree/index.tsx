import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import classnames from 'classnames';
import { ChevronRight, Folder, FolderOpen } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { folderOf, type TreeRow } from 'utils/fileTree';
import { FileIcon } from 'components/FileIcon';
import cssClasses from './FileTree.scss';

const ICON = { size: 14, strokeWidth: 1.75, 'aria-hidden': true } as const;
const ESTIMATED_ROW_HEIGHT = 24;
const OVERSCAN = 12;
/** How far the page keys go. */
const PAGE_ROWS = 15;
/** Letters typed faster than this belong to one name. */
const TYPING_MS = 700;

/**
 * Folders that unfold in place. Only what is in view is drawn. The focus stays on the tree itself and `cursor` says which row
 * the keys are at, so that scrolling it away loses nothing.
 */
export function FileTree({ rows, label, cursor, shown, changed, changedFolders, onCursor, onToggle, onOpen, onRest, onRename }: FileTree.Props) {
  const { t } = useTranslation();
  const scroller = React.useRef<HTMLDivElement>(null);
  const typed = React.useRef({ text: '', at: 0 });
  const id = React.useId();
  const at = Math.max(0, rows.findIndex(({ path }) => path === cursor));
  const row = rows[at];
  const getItemKey = React.useCallback((index: number) => rows[index]!.path, [rows]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    getItemKey,
    overscan: OVERSCAN,
    directDomUpdates: true,
    directDomUpdatesMode: 'position',
    // The row of the keys has to exist, or a screen reader has nothing to read.
    rangeExtractor: (range: Range) => [...new Set([...defaultRangeExtractor(range), ...(at < range.count ? [at] : [])])].toSorted((a, b) => a - b),
  });

  React.useEffect(() => {
    if (cursor !== null && at < rows.length) virtualizer.scrollToIndex(at, { align: 'auto' });
    // Only when it moves, and not when a folder elsewhere opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursor, virtualizer]);

  // Nobody has to have moved the keys there: the first row is where they begin.
  const restedOn = cursor !== null && row?.kind === 'file' ? row.path : null;
  const rest = React.useEffectEvent((path: string | null) => onRest(path));
  React.useEffect(() => {
    rest(restedOn);
    return () => rest(null);
  }, [restedOn]);

  const goTo = (index: number) => {
    const target = rows[Math.max(0, Math.min(rows.length - 1, index))];
    if (target) onCursor(target.path);
  };
  const use = ({ kind, path, isOpen }: TreeRow) => (kind === 'folder' ? onToggle(path, !isOpen) : onOpen(path));

  /** The next row whose name begins with what is typed. A new letter starts below the present row. */
  const goToName = (letter: string, now: number) => {
    const isSame = now - typed.current.at < TYPING_MS;
    typed.current = { text: (isSame ? typed.current.text : '') + letter.toLowerCase(), at: now };
    const { text } = typed.current;
    const from = text.length > 1 ? at : at + 1;
    for (let step = 0; step < rows.length; step++) {
      const index = (from + step) % rows.length;
      if (rows[index]!.name.toLowerCase().startsWith(text)) return goTo(index);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!row || event.ctrlKey || event.metaKey || event.altKey) return;
    const moves: Record<string, () => void> = {
      ...(onRename && { F2: () => onRename(row.path) }),
      ArrowDown: () => goTo(at + 1),
      ArrowUp: () => goTo(at - 1),
      PageDown: () => goTo(at + PAGE_ROWS),
      PageUp: () => goTo(at - PAGE_ROWS),
      Home: () => goTo(0),
      End: () => goTo(rows.length - 1),
      Enter: () => use(row),
      ' ': () => use(row),
      ArrowRight: () => {
        if (row.kind !== 'folder') return;
        if (row.isOpen) goTo(at + 1);
        else onToggle(row.path, true);
      },
      ArrowLeft: () => {
        if (row.isOpen) return onToggle(row.path, false);
        const above = folderOf(row.path);
        if (above !== '') onCursor(above);
      },
    };
    const move = moves[event.key];
    if (move) {
      event.preventDefault();
      typed.current = { text: '', at: 0 };
      move();
    } else if (event.key.length === 1) {
      event.preventDefault();
      goToName(event.key, event.timeStamp);
    }
  };

  return (
    <div ref={scroller} className={cssClasses.scroller} role="tree" aria-label={label} tabIndex={0} aria-activedescendant={row && `${id}-${at}`} onKeyDown={onKeyDown}>
      <div ref={virtualizer.containerRef} className={cssClasses.sizer} role="presentation">
        {virtualizer.getVirtualItems().map(item => {
          const entry = rows[item.index]!;
          const { kind, path, name, level, isOpen, position, of } = entry;
          const isChanged = kind === 'file' ? changed.has(path) : changedFolders.has(path);
          return (
            <div
              key={item.key}
              ref={virtualizer.measureElement}
              data-index={item.index}
              id={`${id}-${item.index}`}
              className={classnames(cssClasses.row, { [cssClasses.at!]: item.index === at, [cssClasses.shown!]: path === shown, [cssClasses.changed!]: isChanged })}
              role="treeitem"
              aria-level={level}
              aria-posinset={position}
              aria-setsize={of}
              aria-selected={path === shown}
              aria-expanded={kind === 'folder' ? isOpen : undefined}
              title={path}
              onPointerEnter={event => event.pointerType === 'mouse' && onRest(kind === 'file' ? path : null)}
              onPointerLeave={() => onRest(null)}
              // The menu of the tree is about the row that the keys are at.
              onContextMenu={() => onCursor(path)}
              onClick={() => {
                onCursor(path);
                use(entry);
              }}
            >
              {Array.from({ length: level - 1 }, (_, index) => (
                <span key={index} className={cssClasses.guide} aria-hidden />
              ))}
              <span className={cssClasses.fold}>{kind === 'folder' && <ChevronRight {...ICON} className={classnames(isOpen && cssClasses.open)} />}</span>
              {kind === 'file' ? <FileIcon path={path} /> : isOpen ? <FolderOpen {...ICON} /> : <Folder {...ICON} />}
              <span className={cssClasses.name}>{name}</span>
              {isChanged && (
                <span className={cssClasses.mark} title={t('files.changed')}>
                  <span className={cssClasses.unseen}>{t('files.changed')}</span>
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export namespace FileTree {
  export interface Props {
    /** All that is unfolded, from top to bottom. */
    rows: readonly TreeRow[];
    label: string;
    /** The path of the row that the keys are at. */
    cursor: string | null;
    /** The file that is open beside it. */
    shown: string | null;
    changed: ReadonlySet<string>;
    /** Those with something changed anywhere inside. */
    changedFolders: ReadonlySet<string>;
    onCursor: (path: string) => void;
    onToggle: (folder: string, isOpen: boolean) => void;
    onOpen: (path: string) => void;
    /** The pointer or the keys are at this file, or at none. */
    onRest: (path: string | null) => void;
    /** Left out where nothing can be renamed. */
    onRename?: ((path: string) => void) | undefined;
  }
}
