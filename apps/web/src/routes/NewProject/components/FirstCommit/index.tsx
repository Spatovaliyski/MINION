import type { FirstCommitPreview } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { Spinner } from 'components/ui/Spinner';
import { Switch } from 'components/ui/Switch';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { focusIfLost } from 'utils/focus';
import { formatBytes } from 'utils/quantity';
import { useFirstCommit } from '../../hooks/useFirstCommit';
import cssClasses from './FirstCommit.scss';

/** So many names are drawn at once. The rest follow when the owner asks, as thousands take a moment. */
const FIRST_SHOWN = 200;

/** The names of a list, all of which the owner can see. */
function Paths({ paths, count }: { paths: string[]; count: number }) {
  const { t } = useTranslation();
  const [isAll, setIsAll] = React.useState(false);
  const list = React.useRef<HTMLUListElement>(null);
  const shown = isAll ? paths : paths.slice(0, FIRST_SHOWN);

  React.useEffect(() => {
    if (isAll) focusIfLost(list.current);
  }, [isAll]);

  return (
    <>
      {/* Focusable, so that the keyboard can scroll it. */}
      <ul ref={list} className={cssClasses.paths} tabIndex={0}>
        {shown.map(path => (
          <li key={path}>{path}</li>
        ))}
        {count > shown.length && <li>{t('setup.commit.more', { count: count - shown.length })}</li>}
      </ul>
      {shown.length < paths.length && (
        <Button size="sm" kind="ghost" onClick={() => setIsAll(true)}>
          {t('setup.commit.show_all', { count: paths.length })}
        </Button>
      )}
    </>
  );
}

/** Shows what making this folder a repository would commit, and does it once the owner says yes. */
export function FirstCommit({ folder, onDone, onCancel }: FirstCommit.Props) {
  const { t } = useTranslation();
  const { preview, loading, making, problem, make } = useFirstCommit(folder);
  const [includeLarge, setIncludeLarge] = React.useState(false);
  const titleId = React.useId();
  const large = preview?.leftOut.find(group => group.why === 'large');
  const leftOut = preview?.leftOut.filter(group => group.why !== 'large' || !includeLarge) ?? [];

  const group = React.useRef<HTMLDivElement>(null);
  // A commit takes a while: what counts afterwards is the form as it is then, if it is still there.
  const done = React.useRef(onDone);
  const isMounted = React.useRef(true);

  React.useEffect(() => {
    done.current = onDone;
  });

  React.useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  // The button that opened this, or the one that was pressed in it, is gone or greyed out.
  React.useEffect(() => {
    if (!making) focusIfLost(group.current);
  }, [making]);

  const commit = async () => {
    if ((await make(includeLarge)) && isMounted.current) done.current();
  };

  const takes = ({ files }: FirstCommitPreview) => {
    const extra = includeLarge ? large : undefined;
    return t('setup.commit.takes', { count: files.count + (extra?.count ?? 0), size: formatBytes(files.bytes + (extra?.bytes ?? 0)) });
  };

  return (
    <div ref={group} tabIndex={-1} className={cssClasses.commit} role="group" aria-labelledby={titleId}>
      <strong id={titleId}>{t('setup.commit.title')}</strong>
      {loading && (
        <p className={cssClasses.waiting} role="status">
          <Spinner size="sm" />
          {t('setup.commit.looking')}
        </p>
      )}
      {problem && (
        <div className={cssClasses.problem} role="alert">
          <p>{t(problem.reason === 'unconfirmed' ? 'setup.commit.unconfirmed' : `setup.problem.${problem.reason}`)}</p>
          {problem.detail && <p>{t('setup.commit.detail', { detail: problem.detail })}</p>}
        </div>
      )}
      {preview && !loading && (
        <>
          <p>{takes(preview)}</p>
          <Paths paths={preview.files.paths} count={preview.files.count} />
          {includeLarge && large && <Paths paths={large.paths} count={large.count} />}
          {leftOut.map(group => (
            <div key={group.why} className={cssClasses.group}>
              <p>{t(`setup.commit.left_out.${group.why}`, { count: group.count })}</p>
              <Paths paths={group.paths} count={group.count} />
            </div>
          ))}
          {leftOut.some(group => group.why !== 'ignored') && <p className={cssClasses.hint}>{t('setup.commit.ignore_hint')}</p>}
          {large && (
            <Switch
              label={t('setup.commit.include_large', { count: large.count, size: formatBytes(large.bytes) })}
              checked={includeLarge}
              disabled={making}
              onChange={setIncludeLarge}
            />
          )}
          <p className={cssClasses.hint}>{t('setup.commit.names_hint')}</p>
        </>
      )}
      <div className={cssClasses.buttons}>
        {preview && !loading && (
          <Button kind="primary" loading={making} onClick={() => void commit()}>
            {t('setup.commit.confirm')}
          </Button>
        )}
        <Button kind="ghost" disabled={making} onClick={onCancel}>
          {t('setup.commit.cancel')}
        </Button>
      </div>
    </div>
  );
}

export namespace FirstCommit {
  export interface Props {
    /** A folder without a repository. Give the component a `key` for each one. */
    folder: string;
    /** It is a repository now. */
    onDone: () => void;
    onCancel: () => void;
  }
}
