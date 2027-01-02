import type { ErrorCode } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { TextField } from 'components/ui/TextField';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { nameOf } from 'utils/fileTree';

const SPECIFIC: readonly ErrorCode[] = ['conflict', 'rule_broken', 'not_found', 'unavailable'];

/** Asks for the name of a new file, or for another name of one. Stays open with what was in the way. */
export function NameDialog({ ask, onDone, onClose }: NameDialog.Props) {
  const { t } = useTranslation();
  const formId = React.useId();
  const isNew = ask.kind === 'make';
  const first = isNew ? (ask.folder === '' ? '' : `${ask.folder}/`) : nameOf(ask.path);
  const [name, setName] = React.useState(first);
  const [problem, setProblem] = React.useState<ErrorCode | null>(null);
  const [isBusy, setIsBusy] = React.useState(false);
  const isReady = name !== first && name.trim() !== '' && !name.endsWith('/');

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!isReady || isBusy) return;
    setIsBusy(true);
    const found = await onDone(name);
    setIsBusy(false);
    if (found === null) onClose();
    else setProblem(found);
  };

  return (
    <Dialog
      open
      title={isNew ? t('files.make.title') : t('files.rename.title', { name: first })}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t('common.close')}</Button>
          <Button type="submit" form={formId} kind="primary" disabled={!isReady} loading={isBusy}>
            {t(isNew ? 'files.make.done' : 'files.rename.done')}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={event => void submit(event)}>
        <TextField
          label={t(isNew ? 'files.make.field' : 'files.rename.field')}
          hint={isNew ? t('files.make.hint') : undefined}
          error={problem === null ? undefined : t(`files.place_failed.${SPECIFIC.includes(problem) ? problem : 'other'}`)}
          value={name}
          maxLength={isNew ? 1_000 : 255}
          autoComplete="off"
          spellCheck={false}
          data-autofocus
          onFocus={event => {
            // What is mostly typed over: all but the folder, or but the end that tells its kind.
            const end = first.lastIndexOf('.');
            if (name === first) event.target.setSelectionRange(isNew ? first.length : 0, isNew || end <= 0 ? first.length : end);
          }}
          onChange={event => {
            setName(event.target.value);
            setProblem(null);
          }}
        />
      </form>
    </Dialog>
  );
}

export namespace NameDialog {
  /** make: in this folder, '' for the top. rename: this file or folder. */
  export type Ask = { kind: 'make'; folder: string } | { kind: 'rename'; path: string };
  export interface Props {
    ask: Ask;
    /** Resolves with what was in the way, or null. */
    onDone: (name: string) => Promise<ErrorCode | null>;
    onClose: () => void;
  }
}
