import classnames from 'classnames';
import { IconButton } from 'components/ui/IconButton';
import { FolderTree, X } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { OpenFile } from 'utils/fileDesk';
import { folderOf, nameOf } from 'utils/fileTree';
import { FileIcon } from '../FileIcon';
import cssClasses from './FileTabs.scss';

const ICON = { size: 14, strokeWidth: 1.75, 'aria-hidden': true } as const;

/** The files that are open. A dot stands for what isn't saved. Without room for the tree beside them, it has a button here. */
export function FileTabs({ files, shown, onShow, onClose, onTree }: FileTabs.Props) {
  const { t } = useTranslation();
  const current = React.useRef<HTMLLIElement>(null);
  React.useEffect(() => {
    current.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [shown]);

  /** Two files of one name also say which folder they are in. */
  const nameIn = (path: string) => (files.some(other => other.path !== path && nameOf(other.path) === nameOf(path)) ? `${nameOf(path)} · ${nameOf(folderOf(path)) || '/'}` : nameOf(path));

  return (
    <div className={cssClasses.wrapper}>
      <IconButton className={cssClasses.tree} label={t('files.show_tree')} icon={<FolderTree {...ICON} />} onClick={onTree} />
      <ul className={cssClasses.tabs} aria-label={t('files.tabs')}>
        {files.map(({ path, isDirty }) => {
          const name = nameIn(path);
          return (
            <li
              key={path}
              ref={path === shown ? current : undefined}
              className={classnames(cssClasses.tab, { [cssClasses.shown!]: path === shown, [cssClasses.dirty!]: isDirty })}
              // The middle button, as in a browser.
              onAuxClick={event => event.button === 1 && onClose(path)}
            >
              <button type="button" className={cssClasses.choose} title={path} aria-current={path === shown} onClick={() => onShow(path)}>
                <FileIcon path={path} />
                <span className={cssClasses.name}>{name}</span>
                {isDirty && <span className={cssClasses.unseen}>{t('files.unsaved')}</span>}
              </button>
              <span className={cssClasses.end}>
                {isDirty && <span className={cssClasses.dot} aria-hidden />}
                <IconButton className={cssClasses.close} label={t('files.close', { name })} icon={<X {...ICON} />} onClick={() => onClose(path)} />
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export namespace FileTabs {
  export interface Props {
    files: readonly OpenFile[];
    shown: string | null;
    onShow: (path: string) => void;
    onClose: (path: string) => void;
    /** Brings the tree to the front. */
    onTree: () => void;
  }
}
