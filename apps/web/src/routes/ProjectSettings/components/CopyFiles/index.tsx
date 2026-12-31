import type { ProjectView } from '@orc/contracts';
import { Row } from 'components/Row';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { Skeleton } from 'components/ui/Skeleton';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useCopyCandidates } from '../../hooks/useProjectFiles';
import cssClasses from '../shared.scss';

/** The files to choose from, ticked and saved as one. Mounted only while open, so each time starts clean. */
function Choice({ project, busy, onSave, onClose }: Omit<CopyFiles.Props, 'isLocal'> & { onClose: () => void }) {
  const { t } = useTranslation();
  const formId = React.useId();
  const { value: candidates, error } = useCopyCandidates(project.id, true);
  const [draft, setDraft] = React.useState<string[] | null>(null);
  const chosen = draft ?? project.copyFiles;
  // A chosen file can be gone from the checkout for a while, and must stay removable.
  const files = [...new Set([...(candidates ?? []), ...project.copyFiles])].sort();
  const isLoading = candidates === null && !error;

  return (
    <Dialog
      open
      title={t('projectSettings.copy.title')}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t('projectSettings.cancel')}</Button>
          <Button type="submit" form={formId} kind="primary" loading={busy} disabled={draft === null}>
            {t('projectSettings.save')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className={cssClasses.form}
        onSubmit={async event => {
          event.preventDefault();
          if (draft !== null && (await onSave(draft))) onClose();
        }}
      >
        <p>{t('projectSettings.copy.intro')}</p>
        <p className={cssClasses.warn}>{t('projectSettings.copy.warning')}</p>
        {isLoading && <Skeleton shape="block" />}
        {error && <p className={cssClasses.failure}>{t('projectSettings.copy.failed')}</p>}
        {files.length === 0 && !isLoading && !error && <p>{t('projectSettings.copy.none')}</p>}
        {files.length > 0 && (
          <fieldset className={cssClasses.files}>
            <legend className={cssClasses.legend}>{t('projectSettings.copy.title')}</legend>
            {files.map(file => (
              <label key={file} className={cssClasses.file}>
                <input
                  type="checkbox"
                  checked={chosen.includes(file)}
                  onChange={event => setDraft(event.target.checked ? [...chosen, file] : chosen.filter(other => other !== file))}
                />
                <span>{file}</span>
              </label>
            ))}
          </fieldset>
        )}
      </form>
    </Dialog>
  );
}

/** Which ignored files, such as `.env`, new worktrees get a copy of. Only the PC may look for them. */
export function CopyFiles({ project, isLocal, busy, onSave }: CopyFiles.Props) {
  const { t } = useTranslation();
  const [isChoosing, setIsChoosing] = React.useState(false);

  return (
    <div role="group" aria-label={t('projectSettings.copy.title')}>
      <Row
        label={t('projectSettings.copy.title')}
        hint={
          <>
            <span>{t('projectSettings.copy.hint')}</span>
            {project.copyFiles.length > 0 && <span className={cssClasses.why}>{t('projectSettings.copy.chosen', { files: project.copyFiles.join(', ') })}</span>}
            {isLocal === false && <span className={cssClasses.why}>{t('projectSettings.only_pc')}</span>}
          </>
        }
      >
        <Button size="sm" disabled={isLocal !== true} onClick={() => setIsChoosing(true)}>
          {t('projectSettings.copy.choose')}
        </Button>
      </Row>
      {isChoosing && <Choice project={project} busy={busy} onSave={onSave} onClose={() => setIsChoosing(false)} />}
    </div>
  );
}

export namespace CopyFiles {
  export interface Props {
    project: ProjectView;
    isLocal: boolean | null;
    busy: boolean;
    onSave: (files: string[]) => Promise<boolean>;
  }
}
