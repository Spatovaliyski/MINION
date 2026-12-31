import { Button } from 'components/ui/Button';
import { SegmentedControl } from 'components/ui/SegmentedControl';
import { TextField } from 'components/ui/TextField';
import { useEnvironment } from 'hooks/useEnvironment';
import type { AddProjectProblem } from 'hooks/useAddProject';
import { CircleCheck } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { focusIfLost } from 'utils/focus';
import { folderNameOf } from 'utils/repository';
import type { ProjectForm } from '../../hooks/useProjectForm';
import { CloneFields } from '../CloneFields';
import { FirstCommit } from '../FirstCommit';
import { Step } from '../Step';
import cssClasses from './ProjectStep.scss';

/** Which folder becomes the project: one that is there, one that is cloned first, or one made a repository. */
export function ProjectStep({ form, foundBranch, problem, checking, notices, onBack, onContinue, ...step }: ProjectStep.Props) {
  const { t } = useTranslation();
  const { isLocal } = useEnvironment();
  const { folder, path, isClone, cloning, toClone, isCommitting, clonedInto } = form;
  const formId = React.useId();
  const mainRef = React.useRef<HTMLButtonElement>(null);
  const makeRef = React.useRef<HTMLButtonElement>(null);
  const wasCloneBusy = React.useRef(false);
  const isCloneBusy = cloning.starting || cloning.isCloning;

  // What was pressed to start or stop it is gone or was greyed out.
  React.useEffect(() => {
    if (wasCloneBusy.current && !isCloneBusy) focusIfLost(mainRef.current);
    wasCloneBusy.current = isCloneBusy;
  }, [isCloneBusy]);

  // After a cancel, back to the button that had opened the list.
  React.useEffect(() => {
    if (!isCommitting) focusIfLost(makeRef.current);
  }, [isCommitting]);

  const action = () => {
    if (!isClone) {
      // The commit that is shown has its own main button, and it leads on.
      if (isCommitting) return null;
      return (
        <Button ref={mainRef} size="lg" type="submit" form={formId} kind="primary" loading={checking} disabled={folder.trim() === '' || isLocal !== true}>
          {t('setup.next')}
        </Button>
      );
    }
    if (cloning.isCloning) return null;
    return (
      <Button
        ref={mainRef}
        size="lg"
        type="submit"
        form={formId}
        kind="primary"
        loading={cloning.starting}
        disabled={!toClone.address || !toClone.parent || !toClone.name || isLocal !== true}
      >
        {t('setup.clone.start')}
      </Button>
    );
  };

  return (
    <Step {...step} back={onBack} note={t(isLocal === false ? 'setup.only_pc' : 'setup.nothing_added')} action={action()}>
      {notices}
      <form
        id={formId}
        className={cssClasses.form}
        onSubmit={event => {
          event.preventDefault();
          if (isLocal !== true) return;
          if (isClone) void cloning.start(toClone);
          else if (folder.trim() !== '') onContinue();
        }}
      >
        <SegmentedControl
          label={t('setup.source')}
          className={cssClasses.source}
          options={[
            { value: 'folder', label: t('setup.source_folder') },
            { value: 'clone', label: t('setup.source_clone') },
          ]}
          value={isClone ? 'clone' : 'folder'}
          disabled={cloning.isCloning}
          onChange={form.setSource}
        />
        {isClone ? (
          <CloneFields
            value={form.cloneFields}
            clone={cloning.clone}
            problem={cloning.problem}
            stopping={cloning.stopping}
            onStop={() => void cloning.stop()}
            onChange={form.changeClone}
          />
        ) : (
          <>
            {clonedInto && (
              <p className={cssClasses.hint} role="status">
                {t('setup.clone.done', { folder: clonedInto })}
              </p>
            )}
            <div className={cssClasses.folder}>
              <TextField
                className={cssClasses.mono}
                label={t('setup.folder')}
                placeholder={t('setup.folder_placeholder')}
                error={problem && problem.reason !== 'no_branch' ? t(`setup.problem.${problem.reason}`) : undefined}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                value={folder}
                onChange={event => form.changeFolder(event.target.value)}
              />
              {foundBranch !== null && !problem && (
                <p className={cssClasses.found} role="status">
                  <CircleCheck size={14} strokeWidth={2} aria-hidden />
                  {t('setup.repository_found', { branch: foundBranch })}
                </p>
              )}
            </div>
            {(problem?.reason === 'no_repository' || problem?.reason === 'no_commit') && !isCommitting && (
              <Button ref={makeRef} size="sm" className={cssClasses.own} onClick={() => form.setCommitting(true)}>
                {t(problem.reason === 'no_commit' ? 'setup.make_commit' : 'setup.make_repository')}
              </Button>
            )}
            {isCommitting && (
              <FirstCommit
                key={path}
                folder={path}
                onDone={() => {
                  form.setCommitting(false);
                  onContinue();
                }}
                onCancel={() => form.setCommitting(false)}
              />
            )}
            {problem && problem.repositories.length > 0 && (
              <div className={cssClasses.repositories}>
                <p id="found-repositories">{t('setup.found')}</p>
                <ul aria-labelledby="found-repositories">
                  {problem.repositories.map(repository => (
                    <li key={repository}>
                      <Button size="sm" onClick={() => form.changeFolder(repository)}>
                        {repository}
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className={cssClasses.fields}>
              <TextField
                label={t('setup.name')}
                labelNote={t('setup.optional')}
                hint={t('setup.name_hint')}
                placeholder={folderNameOf(path)}
                maxLength={60}
                autoComplete="off"
                value={form.name}
                onChange={event => form.setName(event.target.value)}
              />
              <TextField
                className={cssClasses.mono}
                label={t('setup.branch')}
                labelNote={t('setup.optional')}
                hint={t('setup.branch_hint')}
                placeholder={foundBranch ?? undefined}
                error={problem?.reason === 'no_branch' ? t('setup.problem.no_branch') : undefined}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                value={form.branch}
                onChange={event => form.changeBranch(event.target.value)}
              />
            </div>
          </>
        )}
      </form>
    </Step>
  );
}

export namespace ProjectStep {
  export interface Props extends Pick<Step.Props, 'heading' | 'isMoved'> {
    form: ProjectForm;
    /** Null until the folder was read. */
    foundBranch: string | null;
    problem: AddProjectProblem | null;
    checking: boolean;
    /** What the PC lacks, for a later project. */
    notices?: React.ReactNode;
    onBack?: () => void;
    /** The folder is named; the next step is up to the page. */
    onContinue: () => void;
  }
}
