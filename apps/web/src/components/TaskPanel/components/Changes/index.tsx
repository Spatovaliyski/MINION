import type { DiffFile, DiffPage, ErrorCode, Id, ReviewFlag, Sha } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { Skeleton } from 'components/ui/Skeleton';
import { useTaskDiff, type TaskDiff } from 'hooks/useTaskDiff';
import { useTaskWork } from 'hooks/useTaskWork';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { CommentPlace, LineComment } from 'utils/lineComments';
import { Patch } from '../Patch';
import cssClasses from './Changes.scss';

// Everything here was written by an agent, so it is plain text, never markup.

function File({ file, flags, isShown, onShow }: { file: DiffFile; flags: readonly ReviewFlag[]; isShown: boolean; onShow: () => void }) {
  const { t } = useTranslation();
  const isBinary = file.added === null || file.removed === null;
  return (
    <li>
      <button type="button" className={cssClasses.file} aria-pressed={isShown} onClick={onShow}>
        <span className={cssClasses.path}>{file.oldPath ? t('taskPanel.changes.renamed', { from: file.oldPath, to: file.path }) : file.path}</span>
        {file.status !== 'M' && <span className={cssClasses.note}>{t(`taskPanel.changes.status.${file.status}`)}</span>}
        {isBinary ? (
          <span className={cssClasses.note}>{t('taskPanel.changes.binary')}</span>
        ) : (
          <span className={cssClasses.counts}>
            <span className={cssClasses.spoken}>{t('taskPanel.changes.counts', { added: file.added, removed: file.removed })}</span>
            <span className={cssClasses.added} aria-hidden>
              +{file.added}
            </span>
            <span className={cssClasses.removed} aria-hidden>
              -{file.removed}
            </span>
          </span>
        )}
        {flags.map(flag => (
          <span key={flag.kind} className={cssClasses.flag}>
            {t(`taskPanel.flags.kind.${flag.kind}`)}
          </span>
        ))}
      </button>
    </li>
  );
}

/** Lines were counted, but the PC sent none of them. */
const isHeldBack = (file: DiffFile | undefined, { patch, nextCursor }: Pick<DiffPage, 'patch' | 'nextCursor'>): boolean => !!file && (file.added ?? 0) + (file.removed ?? 0) > 0 && patch === '' && !nextCursor;

/** The files, and the unified diff of one or all of them, with the owner's comments. */
function View({ source: { diff, loading, error, loadingMore, loadMore }, path, setPath, comments, canComment, onWrite, onRemove }: ViewProps) {
  const { t } = useTranslation();
  // Reading another file must not make the list of files disappear.
  const [files, setFiles] = React.useState<Pick<TaskDiff, 'headSha' | 'files'> & Partial<Pick<TaskDiff, 'flags'>> | null>(null);

  React.useEffect(() => {
    if (!diff) return;
    setFiles(diff);
    // Another commit may not contain the file that was open.
    if (path !== null && !diff.files.some(file => file.path === path)) setPath(null);
  }, [diff, path, setPath]);

  if (error === 'not_found') return <p className={cssClasses.message}>{t('taskPanel.changes.none')}</p>;
  if (error && !diff) return <p className={cssClasses.message}>{t(error === 'stale' ? 'taskPanel.newer' : 'taskPanel.changes.failed')}</p>;
  if (!files) {
    return (
      <div className={cssClasses.wrapper} role="status" aria-label={t('taskPanel.changes.loading')}>
        <Skeleton shape="block" />
      </div>
    );
  }
  if (files.files.length === 0) return <p className={cssClasses.message}>{t('taskPanel.changes.empty')}</p>;

  const hint = canComment ? 'taskPanel.comments.hint' : comments.length > 0 ? 'taskPanel.comments.kept' : null;

  return (
    <div className={cssClasses.wrapper}>
      <ul className={cssClasses.files} aria-label={t('taskPanel.changes.files')}>
        {files.files.length > 1 && (
          <li>
            <button type="button" className={cssClasses.file} aria-pressed={path === null} onClick={() => setPath(null)}>
              <span className={cssClasses.path}>{t('taskPanel.changes.all_files', { number: files.files.length })}</span>
            </button>
          </li>
        )}
        {files.files.map(file => (
          <File
            key={file.path}
            file={file}
            flags={files.flags?.filter(flag => flag.path === file.path) ?? []}
            isShown={path === file.path || files.files.length === 1}
            onShow={() => setPath(file.path)}
          />
        ))}
      </ul>
      {loading ? (
        <div role="status" aria-label={t('taskPanel.changes.loading')}>
          <Skeleton shape="block" />
        </div>
      ) : (
        diff && (
          <>
            {isHeldBack(files.files.length === 1 ? files.files[0] : files.files.find(file => file.path === path), diff) && <p className={cssClasses.message}>{t('taskPanel.changes.secret')}</p>}
            {hint && <p className={cssClasses.message}>{t(hint)}</p>}
            <Patch
              patch={diff.patch}
              sha={diff.headSha}
              label={path === null ? t('taskPanel.changes.patch_all') : t('taskPanel.changes.patch', { name: path })}
              comments={comments}
              canComment={canComment}
              onWrite={onWrite}
              onRemove={onRemove}
            />
          </>
        )
      )}
      {error && <p className={cssClasses.message}>{t('taskPanel.changes.more_failed')}</p>}
      {diff?.nextCursor && !loading && (
        <Button size="sm" className={cssClasses.more} loading={loadingMore} onClick={() => void loadMore()}>
          {t('taskPanel.changes.more')}
        </Button>
      )}
    </div>
  );
}

interface ViewProps extends Pick<Changes.Props, 'comments' | 'canComment' | 'onWrite' | 'onRemove'> {
  source: { diff: (Omit<DiffPage, 'baseSha'> & { flags?: ReviewFlag[] }) | null; loading: boolean; error: ErrorCode | null; loadingMore: boolean; loadMore: () => Promise<void> };
  /** Null for all files. */
  path: string | null;
  setPath: (path: string | null) => void;
}

/** What the agent handed in, at one commit. */
export function Changes({ taskId, sha, onNewer, ...rest }: Changes.Props) {
  const { t } = useTranslation();
  const [path, setPath] = React.useState<string | null>(null);
  const source = useTaskDiff(taskId, sha, path);
  const { diff } = source;

  React.useEffect(() => {
    if (diff && diff.headSha !== sha) onNewer(diff.headSha);
  }, [diff, sha, onNewer]);

  if (sha === null) return <p className={cssClasses.message}>{t('taskPanel.changes.none')}</p>;
  return <View source={source} path={path} setPath={setPath} {...rest} />;
}

const NO_COMMENTS: readonly LineComment[] = [];
const nothing = () => {};

/** What the agent has changed so far, while it works. Only to look at: the next moment it can be something else. */
export function WorkChanges({ taskId }: { taskId: Id }) {
  const { t } = useTranslation();
  const [path, setPath] = React.useState<string | null>(null);
  const source = useTaskWork(taskId, path);
  return (
    <>
      <p className={cssClasses.draft}>{t('taskPanel.changes.draft')}</p>
      <View source={source} path={path} setPath={setPath} comments={NO_COMMENTS} canComment={false} onWrite={nothing} onRemove={nothing} />
    </>
  );
}

export namespace Changes {
  export interface Props {
    taskId: Id;
    /** The commit to show. Null while the task has none. */
    sha: Sha | null;
    /** What was loaded belongs to a newer commit than `sha`. */
    onNewer: (sha: Sha) => void;
    /** The owner's unsent comments, on whatever commit. */
    comments: readonly LineComment[];
    /** Whether the task is where comments can be sent. If not, existing ones stay and no new ones begin. */
    canComment: boolean;
    /** Both must stay the same function, see `Patch`. */
    onWrite: (comment: LineComment) => void;
    onRemove: (place: CommentPlace) => void;
  }
}
