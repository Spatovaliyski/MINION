import type { CloneProblem, CloneView } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { TextField } from 'components/ui/TextField';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { focusIfLost } from 'utils/focus';
import cssClasses from './CloneFields.scss';

/** What to clone and where to, and how the running clone is doing. */
export function CloneFields({ value, onChange, clone, problem, stopping, onStop }: CloneFields.Props) {
  const { t } = useTranslation();
  const isCloning = clone?.state === 'cloning';
  const stopRef = React.useRef<HTMLButtonElement>(null);

  // The button that started it is gone.
  React.useEffect(() => {
    if (isCloning) focusIfLost(stopRef.current);
  }, [isCloning]);
  const errorOf = (...reasons: CloneProblem['reason'][]) =>
    problem && reasons.includes(problem.reason) ? t(`setup.clone.problem.${problem.reason}`) : undefined;
  const field = (name: keyof CloneFields.Value) => ({
    autoComplete: 'off',
    autoCapitalize: 'off',
    spellCheck: false,
    disabled: isCloning,
    value: value[name],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => onChange({ [name]: event.target.value }),
  });
  const isBesideField = problem && ['address', 'credentials', 'folder', 'name', 'exists'].includes(problem.reason);

  return (
    <>
      <TextField
        label={t('setup.clone.address')}
        hint={t('setup.clone.address_hint')}
        placeholder={t('setup.clone.address_placeholder')}
        error={errorOf('address', 'credentials')}
        {...field('address')}
      />
      <TextField label={t('setup.clone.parent')} hint={t('setup.clone.parent_hint')} error={errorOf('folder')} {...field('parent')} />
      <TextField label={t('setup.clone.name')} hint={t('setup.clone.name_hint')} error={errorOf('name', 'exists')} {...field('name')} />
      {isCloning && (
        <div className={cssClasses.waiting}>
          <p role="status">
            {t('setup.clone.into', { folder: clone.folder })} {t(`setup.clone.phase.${clone.phase}`)}
          </p>
          {/* Without a value it only shows that something is going on. */}
          <progress className={cssClasses.bar} aria-label={t('setup.clone.progress')} max={100} value={clone.percent ?? undefined} />
          <Button ref={stopRef} size="sm" loading={stopping} onClick={onStop}>
            {t('setup.clone.stop')}
          </Button>
        </div>
      )}
      {problem && !isBesideField && (
        <div className={cssClasses.problem} role="alert">
          <p>{t(`setup.clone.problem.${problem.reason}`)}</p>
          {problem.detail && <p className={cssClasses.detail}>{t('setup.clone.detail', { detail: problem.detail })}</p>}
        </div>
      )}
    </>
  );
}

export namespace CloneFields {
  export interface Value {
    address: string;
    parent: string;
    name: string;
  }
  export interface Props {
    value: Value;
    onChange: (patch: Partial<Value>) => void;
    clone: CloneView | null;
    problem: CloneProblem | null;
    stopping: boolean;
    onStop: () => void;
  }
}
