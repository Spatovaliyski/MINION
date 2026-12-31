import { NOTE_MAX_CHARS, type Id } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { Switch } from 'components/ui/Switch';
import { TextArea } from 'components/ui/TextArea';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { NotesService } from '../../services/Notes';
import cssClasses from './NoteForm.scss';

/** The one form for a new note. The page it is on decides whom the note is for. Empty again once saved. */
export function NoteForm({ projectId, busy, onCreate, onSaved }: NoteForm.Props) {
  const { t } = useTranslation();
  const pinnedId = React.useId();
  const [text, setText] = React.useState('');
  const [pinned, setPinned] = React.useState(false);

  return (
    <form
      className={cssClasses.form}
      onSubmit={async event => {
        event.preventDefault();
        if (!(await onCreate({ projectId, text, pinned }))) return;
        setText('');
        setPinned(false);
        onSaved?.();
      }}
    >
      <TextArea
        label={t('memory.note_text')}
        hideLabel
        rows={5}
        maxLength={NOTE_MAX_CHARS}
        placeholder={t(projectId === null ? 'memory.shared.placeholder' : 'memory.placeholder')}
        data-autofocus
        value={text}
        onChange={event => setText(event.target.value)}
      />
      <div className={cssClasses.line}>
        <label htmlFor={pinnedId}>{t('memory.pinned')}</label>
        <Switch hideLabel id={pinnedId} label={t('memory.pinned')} checked={pinned} onChange={setPinned} />
      </div>
      <Button type="submit" className={cssClasses.save} loading={busy} disabled={text.trim() === ''}>
        {t('memory.save_note')}
      </Button>
    </form>
  );
}

export namespace NoteForm {
  export interface Props {
    /** Null: for all projects. */
    projectId: Id | null;
    busy: boolean;
    onCreate: (note: NotesService.NewNote) => Promise<boolean>;
    /** For a form that goes away once it has done its work. */
    onSaved?: () => void;
  }
}
