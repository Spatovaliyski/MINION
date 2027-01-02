import { notesTask, TASK_BRIEF_MAX_CHARS, type Id, type Note, type TaskFill } from '@orc/contracts';
import { Group } from 'components/Group';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { Skeleton } from 'components/ui/Skeleton';
import { TextField } from 'components/ui/TextField';
import { useNotes } from 'hooks/useLive';
import { Search } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useNoteActions } from '../../hooks/useNoteActions';
import { useNoteTasks } from '../../hooks/useNoteTasks';
import { NoteSection } from '../NoteSection';
import cssClasses from './NoteList.scss';

/** Fewer are read faster than searched. */
const SEARCH_FROM = 6;

// The text comes back, but not who wrote it, so only the owner's own notes are undone that way.
const canUndo = (note: Note) => note.author.by === 'owner';

/** The notes of one project, or with null those for all projects, never both. Proposals come first. */
export function NoteList({ projectId, onManual }: NoteList.Props) {
  const { t } = useTranslation();
  const { notes: known, error } = useNotes(projectId);
  const { busy, create, update, remove } = useNoteActions();
  const [search, setSearch] = React.useState('');
  const [deleted, setDeleted] = React.useState<Note | null>(null);
  const [asking, setAsking] = React.useState<Note | null>(null);
  /** The notes chosen for the manual. Null while nobody chooses. */
  const [picked, setPicked] = React.useState<ReadonlySet<Id> | null>(null);
  const chooseButton = React.useRef<HTMLButtonElement>(null);
  const undoButton = React.useRef<HTMLButtonElement>(null);
  // A project's list comes with those for all projects, which its agents get too.
  const notes = known?.filter(note => note.projectId === projectId);
  const tasks = useNoteTasks((notes ?? []).flatMap(note => (note.author.by === 'agent' && note.author.taskId !== null ? [note.author.taskId] : [])));

  React.useEffect(() => {
    if (deleted) undoButton.current?.focus();
  }, [deleted]);

  // The button that was pressed goes away with the choosing, and comes back after it.
  const isPicking = picked !== null;
  const wasPicking = React.useRef(false);
  React.useEffect(() => {
    if (wasPicking.current && !isPicking) chooseButton.current?.focus();
    wasPicking.current = isPicking;
  }, [isPicking]);

  if (!notes) {
    if (error) {
      return (
        <p className={cssClasses.message} role="alert">
          {t('memory.failed')}
        </p>
      );
    }
    return (
      <Group>
        <div role="status" aria-label={t('common.loading')}>
          <Skeleton shape="row" />
          <Skeleton shape="row" />
          <Skeleton shape="row" />
        </div>
      </Group>
    );
  }

  const query = search.trim().toLowerCase();
  const found = notes.filter(note => note.text.toLowerCase().includes(query));
  // Proposals wait for the owner, so they don't hide at the end of a list.
  const waiting = found.filter(note => !note.approved);
  const retired = found.filter(note => note.retiredAt !== null);

  const onDelete = (note: Note) => {
    if (!canUndo(note)) return setAsking(note);
    void remove(note.id).then(ok => ok && setDeleted(note));
  };
  const isInUse = (note: Note) => note.approved && note.retiredAt === null;
  const approved = notes.filter(isInUse);
  // Also those that the search hides now. One that was deleted meanwhile is left out.
  const chosen = approved.filter(note => picked?.has(note.id));
  const fill = notesTask(chosen.map(note => note.text));
  const isTooLong = fill.brief.length > TASK_BRIEF_MAX_CHARS;
  const pick = (id: Id, isPicked: boolean) => {
    const next = new Set(picked);
    if (isPicked) next.add(id);
    else next.delete(id);
    setPicked(next);
  };
  const choosing = isPicking ? (
    <>
      <Button size="sm" autoFocus onClick={() => setPicked(null)}>
        {t('memory.cancel')}
      </Button>
      <Button size="sm" kind="primary" disabled={chosen.length === 0 || isTooLong} onClick={() => onManual?.(fill)}>
        {chosen.length === 0 ? t('memory.manual.write_none') : t('memory.manual.write', { count: chosen.length })}
      </Button>
    </>
  ) : (
    <Button ref={chooseButton} size="sm" onClick={() => setPicked(new Set())}>
      {t('memory.manual.choose')}
    </Button>
  );
  const rows = { tasks, busy, onChange: update, onDelete };

  return (
    <div className={cssClasses.wrapper}>
      {/* Stays while it holds words, or deleting a note could leave the list filtered for no visible reason. */}
      {(notes.length >= SEARCH_FROM || search !== '') && (
        <div className={cssClasses.search}>
          <Search size={16} strokeWidth={1.75} aria-hidden />
          <TextField label={t('memory.search')} hideLabel placeholder={t('memory.search')} type="search" value={search} onChange={event => setSearch(event.target.value)} />
        </div>
      )}
      {waiting.length > 0 && <NoteSection {...rows} title={t('memory.waiting')} emptyText="" notes={waiting} />}
      <NoteSection
        {...rows}
        title={waiting.length > 0 ? t('memory.approved') : undefined}
        description={isPicking ? t(isTooLong ? 'memory.manual.too_long' : 'memory.manual.hint') : undefined}
        actions={onManual && approved.length > 0 ? choosing : undefined}
        picking={picked ? { picked, onPick: pick } : undefined}
        notes={found.filter(isInUse)}
        emptyText={t(query ? 'memory.no_match' : projectId === null ? 'memory.empty_all' : 'memory.empty_project')}
        undo={
          deleted
            ? async () => {
                if (await create({ projectId, text: deleted.text, pinned: deleted.pinned })) setDeleted(null);
              }
            : undefined
        }
        undoRef={undoButton}
      />
      {retired.length > 0 && <NoteSection {...rows} title={t('memory.retired')} description={t('memory.retired_hint')} emptyText="" notes={retired} />}
      <Dialog
        open={asking !== null}
        title={t(asking?.approved ? 'memory.confirm.delete_title' : 'memory.confirm.decline_title')}
        onClose={() => setAsking(null)}
        actions={
          <>
            <Button onClick={() => setAsking(null)}>{t('memory.cancel')}</Button>
            <Button
              kind="danger"
              loading={busy}
              onClick={async () => {
                if (await remove(asking!.id)) setAsking(null);
              }}
            >
              {t(asking?.approved ? 'memory.delete' : 'memory.decline')}
            </Button>
          </>
        }
      >
        <p>{t('memory.confirm.question')}</p>
        <p className={cssClasses.quote}>{asking?.text}</p>
      </Dialog>
    </div>
  );
}

export namespace NoteList {
  export interface Props {
    /** Null: the notes for all projects. */
    projectId: Id | null;
    /** Lets the owner choose notes that an agent should make rules of. Left out where there can be no manual. */
    onManual?: ((fill: TaskFill) => void) | undefined;
  }
}
