import type { ProjectView } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { TextField } from 'components/ui/TextField';
import { useMainComputer } from 'hooks/useMainComputer';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from '../../MainComputer.scss';

/** Takes a project back from a computer that is gone for good. The owner types its name, because with two main computers both would merge and push. */
export function RecoverMain({ project, name, open, onClose }: RecoverMain.Props) {
  const { t } = useTranslation();
  const { busy, recover } = useMainComputer();
  const [typed, setTyped] = React.useState('');
  const formId = React.useId();
  const isRight = typed.trim() === project.name;
  const close = () => {
    setTyped('');
    onClose();
  };

  return (
    <Dialog
      open={open}
      title={t('mainComputer.recover.title')}
      onClose={close}
      actions={
        <>
          <Button onClick={close}>{t('mainComputer.cancel')}</Button>
          <Button type="submit" form={formId} kind="danger" loading={busy} disabled={!isRight}>
            {t('mainComputer.recover.submit')}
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
          if (isRight && (await recover(project.id, typed.trim()))) close();
        }}
      >
        <p className={cssClasses.warning}>{t('mainComputer.recover.only', { name })}</p>
        <p>{t('mainComputer.recover.lost', { name })}</p>
        <TextField
          label={t('mainComputer.recover.name')}
          hint={t('mainComputer.recover.name_hint', { project: project.name })}
          value={typed}
          autoComplete="off"
          spellCheck={false}
          onChange={event => setTyped(event.target.value)}
        />
      </form>
    </Dialog>
  );
}

export namespace RecoverMain {
  export interface Props {
    project: ProjectView;
    /** Of the computer that is gone. */
    name: string;
    open: boolean;
    onClose: () => void;
  }
}
