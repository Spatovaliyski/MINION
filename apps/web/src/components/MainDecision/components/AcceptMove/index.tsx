import type { HandoverView } from '@orc/contracts';
import { ChooseFolder } from 'components/ChooseFolder';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { TextField } from 'components/ui/TextField';
import { useMainComputer } from 'hooks/useMainComputer';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { MainDecision } from '../..';
import cssClasses from '../shared.scss';

/** Where an offered project goes on this computer, and what taking it over means. */
export function AcceptMove({ handover, open, name, onClose }: MainDecision.DialogProps & { handover: HandoverView }) {
  const { t } = useTranslation();
  const { busy, accept } = useMainComputer();
  const [folder, setFolder] = React.useState('');
  const [isMissing, setIsMissing] = React.useState(false);
  const formId = React.useId();

  return (
    <Dialog
      open={open}
      title={t('mainComputer.proposal.dialog', { project: handover.projectName })}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t('mainComputer.cancel')}</Button>
          <Button type="submit" form={formId} kind="primary" loading={busy}>
            {t('mainComputer.proposal.submit')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className={cssClasses.content}
        noValidate
        onSubmit={async event => {
          event.preventDefault();
          const path = folder.trim();
          setIsMissing(path === '');
          if (path !== '' && (await accept(handover.id, path))) onClose();
        }}
      >
        <p>{t('mainComputer.proposal.text', { name })}</p>
        <TextField
          data-autofocus
          label={t('mainComputer.proposal.folder')}
          hint={t('mainComputer.proposal.folder_hint')}
          error={isMissing ? t('mainComputer.proposal.folder_missing') : undefined}
          value={folder}
          maxLength={1000}
          autoComplete="off"
          spellCheck={false}
          beside={<ChooseFolder start={folder} disabled={busy} onChoose={setFolder} />}
          onChange={event => {
            setFolder(event.target.value);
            setIsMissing(false);
          }}
        />
        <p>{t('mainComputer.proposal.after', { name })}</p>
        <p>{t('mainComputer.proposal.links', { name })}</p>
      </form>
    </Dialog>
  );
}
