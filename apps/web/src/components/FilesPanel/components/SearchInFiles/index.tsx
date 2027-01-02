import type { FoundInFiles, Id } from '@orc/contracts';
import { FileIcon } from 'components/FileIcon';
import { IconButton } from 'components/ui/IconButton';
import { useFileSearch } from 'hooks/useFileSearch';
import { useLate } from 'hooks/useLate';
import { CaseSensitive } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { FileDesk, FileSearch } from 'utils/fileDesk';
import { folderOf, nameOf } from 'utils/fileTree';
import cssClasses from './SearchInFiles.scss';

const ICON = { size: 14, strokeWidth: 1.75, 'aria-hidden': true } as const;

/** Memoized: it can be hundreds of lines, and each letter typed above would draw them again. */
const Results = React.memo(function Results({ found, onOpen }: { found: FoundInFiles; onOpen: (path: string, line: number) => void }) {
  const { t } = useTranslation();
  return found.files.map(({ path, lines, more }) => (
    <li key={path}>
      <p className={cssClasses.file} title={path}>
        <FileIcon path={path} />
        <span className={cssClasses.name}>{nameOf(path)}</span>
        <span className={cssClasses.folder}>{folderOf(path)}</span>
      </p>
      <ul className={cssClasses.lines} aria-label={path}>
        {lines.map(({ line, before, match, after }) => (
          <li key={line}>
            <button type="button" className={cssClasses.line} onClick={() => onOpen(path, line)}>
              <span className={cssClasses.number}>{line}</span>
              <span className={cssClasses.text}>
                {before}
                <mark>{match}</mark>
                {after}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {more > 0 && <p className={cssClasses.more}>{t('files.search.more', { count: more })}</p>}
    </li>
  ));
});

/** Finds a text in all files, grouped by file. The arrows go through the lines, from the field and back. */
export function SearchInFiles({ projectId, taskId, desk, search }: SearchInFiles.Props) {
  const { t } = useTranslation();
  const { searching, error, again } = useFileSearch(projectId, taskId, desk, search);
  const isLate = useLate(searching);
  const wrapper = React.useRef<HTMLDivElement>(null);
  const field = React.useRef<HTMLInputElement>(null);
  const { text, matchCase, isAsked } = search;
  const found = text === '' ? null : (search.found?.in ?? null);
  const count = found?.files.reduce((sum, { lines }) => sum + lines.length, 0) ?? 0;

  React.useEffect(() => {
    if (!isAsked) return;
    field.current?.focus();
    field.current?.select();
    desk.search({ isAsked: false });
  }, [isAsked, desk]);

  const open = React.useCallback((path: string, line: number) => desk.show(path, line), [desk]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0 || event.nativeEvent.isComposing) return;
    const stops = [field.current!, ...wrapper.current!.querySelectorAll<HTMLElement>(`.${cssClasses.line}`)];
    const at = stops.indexOf(event.target as HTMLElement);
    if (at < 0) return;
    event.preventDefault();
    stops[at + step]?.focus();
  };

  const notes = [
    error && t('files.search.failed'),
    isLate && t('files.search.running'),
    !error && !searching && found && (count === 0 ? t('files.search.none') : t('files.search.found', { count })),
    found?.cut && t(`files.search.cut_${found.cut}`),
    found && found.large > 0 && t('files.search.large', { count: found.large }),
  ].filter(note => typeof note === 'string');

  return (
    <div ref={wrapper} className={cssClasses.wrapper} role="search" aria-label={t('files.search.title')} onKeyDown={onKeyDown}>
      <div className={cssClasses.bar}>
        <input
          ref={field}
          className={cssClasses.field}
          type="text"
          value={text}
          maxLength={200}
          placeholder={t('files.search.field')}
          aria-label={t('files.search.field')}
          aria-describedby="files-search-about"
          autoComplete="off"
          spellCheck={false}
          onChange={event => desk.search({ text: event.target.value })}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && text !== '') again();
          }}
        />
        <IconButton label={t('files.search.match_case')} icon={<CaseSensitive {...ICON} />} aria-pressed={matchCase} onClick={() => desk.search({ matchCase: !matchCase })} />
      </div>
      <p role="status" className={cssClasses.note}>
        {notes.join(' ')}
      </p>
      {found && count > 0 && (
        <ul className={cssClasses.results} aria-label={t('files.search.results')} aria-busy={searching !== null}>
          <Results found={found} onOpen={open} />
        </ul>
      )}
      <p id="files-search-about" className={count > 0 ? cssClasses.unseen : cssClasses.note}>
        {t('files.search.about')}
      </p>
    </div>
  );
}

export namespace SearchInFiles {
  export interface Props {
    projectId: Id;
    taskId: Id | null;
    desk: FileDesk;
    search: FileSearch;
  }
}
