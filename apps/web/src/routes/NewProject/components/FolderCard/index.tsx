import type { ProjectView } from '@orc/contracts';
import { ChooseFolder } from 'components/ChooseFolder';
import { Button } from 'components/ui/Button';
import { Select } from 'components/ui/Select';
import { Spinner } from 'components/ui/Spinner';
import { TextField } from 'components/ui/TextField';
import type { AddProjectProblem } from 'hooks/useAddProject';
import { CircleCheck } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { ProjectsService } from 'services/Projects';
import { desktopFolders } from 'utils/desktop';
import { focusIfLost } from 'utils/focus';
import { folderNameOf } from 'utils/repository';
import type { ProjectForm } from '../../hooks/useProjectForm';
import { FirstCommit } from '../FirstCommit';
import cssClasses from './FolderCard.scss';

/** The value of the standard team among the projects whose team can be copied. */
export const STANDARD_TEAM = '';

/** A project that is on this computer already: which folder, and whether it can be opened. */
export function FolderCard({ form, found, checking, problem, isLocal, opening, projects, teamFrom, onTeamFrom, onCheck, onOpen }: FolderCard.Props) {
  const { t } = useTranslation();
  const { folder, path, isCommitting } = form;
  const makeRef = React.useRef<HTMLButtonElement>(null);
  const canMake = problem?.reason === 'no_repository' || problem?.reason === 'no_commit';
  const hint = isLocal === false ? 'setup.only_pc' : desktopFolders() ? 'setup.folder_hint' : 'setup.folder_hint_browser';

  // After a cancel, back to the button that had opened the list.
  React.useEffect(() => {
    if (!isCommitting) focusIfLost(makeRef.current);
  }, [isCommitting]);

  return (
    <form
      className={cssClasses.card}
      onSubmit={event => {
        event.preventDefault();
        if (found && !opening) onOpen();
      }}
    >
      <TextField
        className={cssClasses.path}
        label={t('setup.folder')}
        placeholder={t('setup.folder_placeholder')}
        hint={folder === '' ? t(hint) : undefined}
        error={problem && problem.reason !== 'no_branch' && problem.reason !== 'runs_app' ? t(`setup.problem.${problem.reason}`) : undefined}
        beside={<ChooseFolder start={path} disabled={opening} onChoose={form.changeFolder} />}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        disabled={isLocal !== true || opening}
        value={folder}
        onChange={event => form.changeFolder(event.target.value)}
      />
      {canMake && !isCommitting && (
        <Button ref={makeRef} className={cssClasses.own} onClick={() => form.setCommitting(true)}>
          {t(problem.reason === 'no_commit' ? 'setup.make_commit' : 'setup.make_repository')}
        </Button>
      )}
      {isCommitting && (
        <FirstCommit
          key={path}
          folder={path}
          onDone={() => {
            form.setCommitting(false);
            onCheck();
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
      {checking && !found && (
        <p className={cssClasses.checking} role="status">
          <Spinner size="sm" />
          {t('setup.checking_folder')}
        </p>
      )}
      {(found || problem?.reason === 'no_branch') && (
        <details className={cssClasses.more} open={problem?.reason === 'no_branch' || undefined}>
          <summary>{t(projects.length > 0 ? 'setup.more_team' : 'setup.more')}</summary>
          <div className={cssClasses.fields}>
            <TextField
              label={t('setup.name')}
              hint={t('setup.name_hint')}
              placeholder={folderNameOf(found?.rootPath ?? path)}
              maxLength={60}
              autoComplete="off"
              value={form.name}
              onChange={event => form.setName(event.target.value)}
            />
            <TextField
              className={cssClasses.mono}
              label={t('setup.branch')}
              hint={t('setup.branch_hint')}
              placeholder={found?.branch}
              error={problem?.reason === 'no_branch' ? t('setup.problem.no_branch') : undefined}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              value={form.branch}
              onChange={event => form.changeBranch(event.target.value)}
            />
            {projects.length > 0 && (
              <Select
                label={t('setup.team')}
                hint={t('setup.team_hint')}
                options={[
                  ...[...projects].reverse().map(({ id, name }) => ({ value: id, label: t('setup.team_of', { name }) })),
                  { value: STANDARD_TEAM, label: t('setup.team_standard') },
                ]}
                value={teamFrom}
                onChange={event => onTeamFrom(event.target.value)}
              />
            )}
          </div>
        </details>
      )}
      {found && problem?.reason === 'runs_app' && (
        <p className={cssClasses.warning} role="alert">
          {t('setup.problem.runs_app')}
        </p>
      )}
      {found && (
        <div className={cssClasses.foot}>
          <p className={cssClasses.found} role="status">
            <CircleCheck size={14} strokeWidth={2} aria-hidden />
            {t('setup.repository_found', { branch: found.branch })}
          </p>
          <Button size="lg" type="submit" kind="primary" loading={opening}>
            {t(problem?.reason === 'runs_app' ? 'setup.add_anyway' : 'setup.open')}
          </Button>
        </div>
      )}
    </form>
  );
}

export namespace FolderCard {
  export interface Props {
    form: ProjectForm;
    /** Null until the folder was looked at, and when it can't be a project. */
    found: ProjectsService.FoundFolder | null;
    checking: boolean;
    problem: AddProjectProblem | null;
    /** Null while unknown. */
    isLocal: boolean | null;
    opening: boolean;
    /** Whose team can be copied. */
    projects: readonly ProjectView[];
    /** A project's id, or STANDARD_TEAM. */
    teamFrom: string;
    onTeamFrom: (value: string) => void;
    /** The folder is another one now, as after its first commit. */
    onCheck: () => void;
    onOpen: () => void;
  }
}
