import type { CloneProblem } from '@orc/contracts';
import { ChooseFolder } from 'components/ChooseFolder';
import { Button } from 'components/ui/Button';
import { TextField } from 'components/ui/TextField';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { focusIfLost } from 'utils/focus';
import type { ProjectForm } from '../../hooks/useProjectForm';
import cssClasses from './CloneCard.scss';

/** With the slash that this path uses. */
const inside = (parent: string, name: string) => `${parent.replace(/[\\/]+$/, '')}${parent.includes('\\') ? '\\' : '/'}${name}`;

/** A project that is not on this computer yet: its address, and only then where it goes. */
export function CloneCard({ form, isLocal, disabled }: CloneCard.Props) {
  const { t } = useTranslation();
  const { cloneFields, toClone, changeClone, cloning } = form;
  const { clone, isCloning, starting, stopping, problem } = cloning;
  const [isNaming, setNaming] = React.useState(false);
  const stopRef = React.useRef<HTMLButtonElement>(null);
  const startRef = React.useRef<HTMLButtonElement>(null);
  const wasCloning = React.useRef(false);

  // The button that started or stopped it is gone.
  React.useEffect(() => {
    if (isCloning) focusIfLost(stopRef.current);
    else if (wasCloning.current) focusIfLost(startRef.current);
    wasCloning.current = isCloning;
  }, [isCloning]);

  const errorOf = (...reasons: CloneProblem['reason'][]) => (problem && reasons.includes(problem.reason) ? t(`setup.clone.problem.${problem.reason}`) : undefined);
  const nameError = errorOf('name', 'exists');
  const isBesideField = problem && ['address', 'credentials', 'folder', 'name', 'exists'].includes(problem.reason);
  const field = (name: keyof ProjectForm['cloneFields']) => ({
    autoComplete: 'off',
    autoCapitalize: 'off',
    spellCheck: false,
    disabled: isCloning || disabled || isLocal !== true,
    value: cloneFields[name],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => changeClone({ [name]: event.target.value }),
  });
  const hasAddress = toClone.address !== '';
  const isComplete = hasAddress && toClone.parent !== '' && toClone.name !== '';

  return (
    <form
      className={cssClasses.card}
      onSubmit={event => {
        event.preventDefault();
        if (isComplete && !isCloning && !starting && !disabled) void cloning.start(toClone);
      }}
    >
      <TextField
        className={cssClasses.address}
        label={t('setup.clone.address')}
        hint={hasAddress ? undefined : t('setup.clone.address_hint')}
        placeholder={t('setup.clone.address_placeholder')}
        error={errorOf('address', 'credentials')}
        {...field('address')}
      />
      {hasAddress && (
        <div className={cssClasses.where}>
          <TextField
            className={cssClasses.address}
            label={t('setup.clone.parent')}
            hint={t('setup.clone.parent_hint')}
            error={errorOf('folder')}
            beside={<ChooseFolder start={toClone.parent} disabled={isCloning || disabled} onChoose={parent => changeClone({ parent })} />}
            {...field('parent')}
          />
          {(isNaming || nameError) && <TextField className={cssClasses.mono} label={t('setup.clone.name')} hint={t('setup.clone.name_hint')} error={nameError} {...field('name')} />}
          {clone && isCloning ? (
            <div className={cssClasses.foot}>
              <p role="status">{t(`setup.clone.phase.${clone.phase}`)}</p>
              <Button ref={stopRef} size="lg" loading={stopping} onClick={() => void cloning.stop()}>
                {t('setup.clone.stop')}
              </Button>
              {/* Without a value it only shows that something is going on. */}
              <progress className={cssClasses.bar} aria-label={t('setup.clone.progress')} max={100} value={clone.percent ?? undefined} />
            </div>
          ) : (
            <div className={cssClasses.foot}>
              <p>
                {isComplete && t('setup.clone.target', { folder: inside(toClone.parent, toClone.name) })}{' '}
                {!isNaming && !nameError && (
                  <button type="button" className={cssClasses.rename} onClick={() => setNaming(true)}>
                    {t('setup.clone.rename')}
                  </button>
                )}
              </p>
              <Button ref={startRef} size="lg" type="submit" kind="primary" loading={starting} disabled={!isComplete || disabled || isLocal !== true}>
                {t('setup.clone.start')}
              </Button>
            </div>
          )}
          {problem && !isBesideField && (
            <div className={cssClasses.problem} role="alert">
              <p>{t(`setup.clone.problem.${problem.reason}`)}</p>
              {problem.detail && <p className={cssClasses.detail}>{t('setup.clone.detail', { detail: problem.detail })}</p>}
            </div>
          )}
        </div>
      )}
    </form>
  );
}

export namespace CloneCard {
  export interface Props {
    form: ProjectForm;
    /** Null while unknown. */
    isLocal: boolean | null;
    /** A project is being opened. */
    disabled: boolean;
  }
}
