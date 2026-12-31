import { Button } from 'components/ui/Button';
import { Plus } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { AddNote } from 'routes/Memory/components/AddNote';
import { NoteList } from 'routes/Memory/components/NoteList';
import { SettingsActions } from '../SettingsActions';

/** Settings > Notes for all projects: what agents know everywhere, and what they propose for it. */
export function SharedNotes() {
  const { t } = useTranslation();
  const [adding, setAdding] = React.useState(false);

  return (
    <>
      <SettingsActions>
        <Button kind="primary" icon={<Plus aria-hidden />} onClick={() => setAdding(true)}>
          {t('memory.add')}
        </Button>
      </SettingsActions>
      <NoteList projectId={null} />
      <AddNote projectId={null} open={adding} onClose={() => setAdding(false)} />
    </>
  );
}
