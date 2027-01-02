import { NOTE_MAX_CHARS, type Note } from '@orc/contracts';
import classnames from 'classnames';
import { Badge } from 'components/ui/Badge';
import { Button } from 'components/ui/Button';
import { IconButton } from 'components/ui/IconButton';
import { TextArea } from 'components/ui/TextArea';
import { Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { formatDateTime } from 'utils/dateFormat';
import { paths } from 'utils/paths';
import type { NoteTask } from '../../hooks/useNoteTasks';
import type { NotesService } from '../../services/Notes';
import cssClasses from './NoteItem.scss';

const ICON = { size: 16, strokeWidth: 1.75 } as const;

function Source({ note, task }: { note: Note; task: NoteTask | undefined }) {
  const { t } = useTranslation();
  const { author } = note;
  if (author.by === 'owner') return <span className={cssClasses.author}>{t('memory.by_you')}</span>;
  return (
    <>
      <span className={cssClasses.author}>{author.role}</span>
      {author.taskId !== null &&
        (task?.sessionId ? (
          <Link className={cssClasses.task} to={paths.session(author.projectId, task.sessionId)}>
            {task.title}
          </Link>
        ) : (
          <span>{task?.title ?? t('memory.a_task')}</span>
        ))}
    </>
  );
}

/** One note as a row: what it says, who wrote it and what the owner can do with it. */
export function NoteItem({ note, task, busy, picking, onChange, onDelete }: NoteItem.Props) {
  const { t } = useTranslation();
  const textId = React.useId();
  const pickId = React.useId();
  const [draft, setDraft] = React.useState<string | null>(null);
  const editButton = React.useRef<HTMLButtonElement>(null);
  const wasEditing = React.useRef(false);
  const isEditing = draft !== null;

  // Back to where the owner was, also for the keyboard.
  React.useEffect(() => {
    if (wasEditing.current && !isEditing) editButton.current?.focus();
    wasEditing.current = isEditing;
  }, [isEditing]);

  const isRetired = note.retiredAt !== null;
  const isEdited = note.updatedAt > note.createdAt;
  const described = { 'aria-describedby': textId };
  // What is being edited isn't saved yet, so it can't be passed on.
  const isPicking = picking !== undefined && !isEditing;
  const pinLabel = t(note.pinned ? 'memory.unpin' : 'memory.pin');

  return (
    <li className={classnames(cssClasses.note, { [cssClasses.picking!]: isPicking })}>
      {isPicking && <input id={pickId} type="checkbox" className={cssClasses.tick} checked={picking.isPicked} onChange={event => picking.onPick(event.target.checked)} />}
      <div className={cssClasses.about}>
        {isPicking ? (
          <label htmlFor={pickId} className={cssClasses.text}>
            {note.text}
          </label>
        ) : draft === null ? (
          <p id={textId} className={cssClasses.text}>
            {note.text}
          </p>
        ) : (
          <form
            className={cssClasses.form}
            onSubmit={async event => {
              event.preventDefault();
              if (await onChange({ text: draft })) setDraft(null);
            }}
          >
            <TextArea label={t('memory.note_text')} hideLabel rows={4} maxLength={NOTE_MAX_CHARS} autoFocus value={draft} onChange={event => setDraft(event.target.value)} />
            <div className={cssClasses.actions}>
              <Button type="submit" size="sm" kind="primary" loading={busy} disabled={draft.trim() === ''}>
                {t('memory.save')}
              </Button>
              <Button size="sm" onClick={() => setDraft(null)}>
                {t('memory.cancel')}
              </Button>
            </div>
          </form>
        )}
        <p className={cssClasses.meta}>
          <Source note={note} task={task} />
          <span>{formatDateTime(note.createdAt)}</span>
          {isEdited && <span>{t('memory.edited', { at: formatDateTime(note.updatedAt) })}</span>}
          {note.pinned && <Badge>{t('memory.pinned')}</Badge>}
          {note.isOutdated && <span>{t('memory.outdated')}</span>}
        </p>
        {!note.approved && <p className={cssClasses.waiting}>{t('memory.proposal_hint')}</p>}
      </div>
      {!isEditing && !isPicking && (
        <div className={note.approved && !isRetired ? cssClasses.icons : cssClasses.decide}>
          {isRetired && (
            <Button {...described} size="sm" kind="ghost" disabled={busy} onClick={() => void onChange({ retired: false })}>
              {t('memory.bring_back')}
            </Button>
          )}
          {note.approved && !isRetired && (
            <IconButton
              {...described}
              className={note.pinned ? cssClasses.on : undefined}
              label={pinLabel}
              icon={note.pinned ? <PinOff {...ICON} /> : <Pin {...ICON} />}
              disabled={busy}
              onClick={() => void onChange({ pinned: !note.pinned })}
            />
          )}
          {!isRetired && <IconButton {...described} ref={editButton} label={t('memory.edit')} icon={<Pencil {...ICON} />} onClick={() => setDraft(note.text)} />}
          {note.approved ? (
            <IconButton {...described} label={t('memory.delete')} icon={<Trash2 {...ICON} />} disabled={busy} onClick={onDelete} />
          ) : (
            <>
              <Button {...described} size="sm" kind="ghost" className={cssClasses.decline} disabled={busy} onClick={onDelete}>
                {t('memory.decline')}
              </Button>
              <Button {...described} size="sm" kind="primary" disabled={busy} onClick={() => void onChange({ approved: true })}>
                {t('memory.approve')}
              </Button>
            </>
          )}
        </div>
      )}
    </li>
  );
}

export namespace NoteItem {
  export interface Props {
    note: Note;
    /** Undefined while it is read, or when the note came from no task. */
    task: NoteTask | undefined;
    busy: boolean;
    /** Set while notes are chosen: a box to tick then takes the place of the buttons. */
    picking?: { isPicked: boolean; onPick: (isPicked: boolean) => void } | undefined;
    onChange: (change: NotesService.Change) => Promise<boolean>;
    onDelete: () => void;
  }
}
