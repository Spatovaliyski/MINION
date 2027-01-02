import { Button } from 'components/ui/Button';
import { Skeleton } from 'components/ui/Skeleton';
import { ChevronRight, Save } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { useFileDesk } from 'hooks/useFileDesk';
import type { OpenFile } from 'utils/fileDesk';
import { foldersAbove, nameOf } from 'utils/fileTree';
import cssClasses from './OpenedFile.scss';

const ICON = { size: 14, strokeWidth: 1.75, 'aria-hidden': true } as const;

/** With the library behind it, which nobody needs before a file is open. */
const CodeEditor = React.lazy(() => import('../CodeEditor').then(module => ({ default: module.CodeEditor })));

/** Where it lies. Each folder leads to its place in the tree. */
function Way({ path, onFolder }: { path: string; onFolder: (folder: string) => void }) {
  const { t } = useTranslation();
  return (
    <nav className={cssClasses.way} aria-label={t('files.path')}>
      {foldersAbove(path).map(folder => (
        <React.Fragment key={folder}>
          <button type="button" className={cssClasses.step} onClick={() => onFolder(folder)}>
            {nameOf(folder)}
          </button>
          <ChevronRight {...ICON} />
        </React.Fragment>
      ))}
      <span className={cssClasses.here} aria-current="page">
        {nameOf(path)}
      </span>
    </nav>
  );
}

/** What the owner has to decide about a file before it can be saved or closed. */
function Ask({ open: { path, ask, file }, files }: { open: OpenFile; files: useFileDesk.Result }) {
  const { t } = useTranslation();
  if (!ask) return null;
  const { isSaving, desk } = files;
  const later = (
    <Button kind="ghost" size="sm" onClick={() => desk.changeFile(path, { ask: null })}>
      {t('files.later')}
    </Button>
  );
  return (
    <div className={cssClasses.ask} role="alert">
      <p>{t(ask.kind === 'changed' ? 'files.ask.changed' : 'files.ask.close', { name: nameOf(path) })}</p>
      <div className={cssClasses.answers}>
        {ask.kind === 'changed' ? (
          <>
            <Button size="sm" onClick={() => files.reload(path)}>
              {t('files.ask.reload')}
            </Button>
            <Button kind="danger" size="sm" loading={isSaving} onClick={() => files.overwrite(path, ask.hash)}>
              {t('files.ask.overwrite')}
            </Button>
          </>
        ) : (
          <>
            {file?.hash && (
              <Button kind="primary" size="sm" loading={isSaving} onClick={() => void files.saveAndClose(path)}>
                {t('files.ask.save')}
              </Button>
            )}
            <Button kind="danger" size="sm" onClick={() => desk.drop(path)}>
              {t('files.ask.discard')}
            </Button>
          </>
        )}
        {later}
      </div>
    </div>
  );
}

/** One open file: where it is, what there is to decide about it, and its text to read or to change. */
export function OpenedFile({ open, files, isAgentHere }: OpenedFile.Props) {
  const { t } = useTranslation();
  const { desk, isSaving } = files;
  const { path, file, error, isDirty, version, goTo } = open;
  const canSave = file !== null && file.hash !== null;
  const note = !file ? null : file.hidden ? t(`files.hidden.${file.hidden}`) : file.readOnly ? t(`files.read_only.${file.readOnly}`) : isAgentHere ? t('files.agent_here') : null;

  return (
    <>
      <div className={cssClasses.head}>
        <Way
          path={path}
          onFolder={folder => {
            desk.toggle(folder, true);
            desk.change({ isTreeInFront: true });
          }}
        />
        {canSave && (
          <Button kind="ghost" size="sm" icon={<Save {...ICON} />} disabled={!isDirty} loading={isSaving} onClick={() => files.save(path)}>
            {t('files.save')}
          </Button>
        )}
      </div>
      <Ask open={open} files={files} />
      {error && (
        <div className={cssClasses.failed}>
          <p>{t(error === 'not_found' ? 'files.not_found' : 'files.failed')}</p>
          <Button size="sm" disabled={files.loading} onClick={files.refetch}>
            {t('files.refresh')}
          </Button>
        </div>
      )}
      {note && <p className={cssClasses.note}>{note}</p>}
      {!file && !error && (
        <div className={cssClasses.loading} role="status" aria-label={t('files.loading')}>
          <Skeleton shape="block" />
        </div>
      )}
      {file && !file.hidden && (
        <React.Suspense fallback={<div className={cssClasses.loading}><Skeleton shape="block" /></div>}>
          <CodeEditor
            key={path}
            path={path}
            name={nameOf(path)}
            text={file.text}
            version={version}
            isReadOnly={!canSave}
            kept={desk.editor(path)}
            goTo={goTo}
            onKeep={editor => desk.keep(path, editor)}
            onSave={() => files.save(path)}
            onDefine={name => void files.define(name)}
          />
        </React.Suspense>
      )}
    </>
  );
}

export namespace OpenedFile {
  export interface Props {
    open: OpenFile;
    files: useFileDesk.Result;
    /** An agent works in this folder now, and can write the same file. */
    isAgentHere: boolean;
  }
}
