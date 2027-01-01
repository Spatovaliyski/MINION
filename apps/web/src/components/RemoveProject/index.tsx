import type { ProjectView } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { useRemoveProject } from 'hooks/useRemoveProject';
import { useTranslation } from 'react-i18next';

/** Asks before a project is taken out of the app, and says what stays. */
export function RemoveProject({ project, open, onClose }: RemoveProject.Props) {
  const { t } = useTranslation();
  const { busy, remove } = useRemoveProject();

  return (
    <Dialog
      open={open}
      title={t('projectSettings.remove.question', { name: project.name })}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t('projectSettings.cancel')}</Button>
          <Button
            kind="danger"
            loading={busy}
            onClick={async () => {
              if (await remove(project.id)) onClose();
            }}
          >
            {t('projectSettings.remove.action')}
          </Button>
        </>
      }
    >
      <p>{t(project.main?.state === 'elsewhere' ? 'projectSettings.remove.stays_copy' : 'projectSettings.remove.stays')}</p>
    </Dialog>
  );
}

export namespace RemoveProject {
  export interface Props {
    project: ProjectView;
    open: boolean;
    onClose: () => void;
  }
}
