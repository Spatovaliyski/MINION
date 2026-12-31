import type { ProjectView } from '@orc/contracts';
import { useAddProject } from 'hooks/useAddProject';
import { useEnvironment } from 'hooks/useEnvironment';
import { useOverview } from 'hooks/useLive';
import { useSetup } from 'hooks/useSetup';
import { AppFrame } from 'layouts/AppFrame';
import { CircleAlert } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useStaffTeam } from 'routes/Team/hooks/useStaffTeam';
import { FOCUS_COMPOSER, paths } from 'utils/paths';
import { CloneCard } from './components/CloneCard';
import { FolderCard, STANDARD_TEAM } from './components/FolderCard';
import { useFolderCheck } from './hooks/useFolderCheck';
import { useProjectForm } from './hooks/useProjectForm';
import { missingNeed } from './plan';
import cssClasses from './NewProject.scss';

/**
 * Opens a project from a folder on this computer, or clones one first. It begins with a team that can
 * work and leads right to its chat, where the team can be changed.
 */
export function NewProject({ isFirst = false, onFinishing }: NewProject.Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const overview = useOverview();
  /** The projects as the last button found them. The one it adds is listed before the page is left. */
  const [atSubmit, setAtSubmit] = React.useState<readonly ProjectView[] | null>(null);
  const isOpening = atSubmit !== null;
  const projects = atSubmit ?? overview?.projects ?? [];
  const accounts = overview?.accounts ?? [];
  const { isLocal } = useEnvironment();
  const { setup } = useSetup();
  const { problem, add, refuse, dismiss } = useAddProject();
  const staffTeam = useStaffTeam();
  // Undefined until chosen: then the latest project's team, which is how the owner works now.
  const [teamFrom, setTeamFrom] = React.useState<string>();
  const copyFrom = projects.find(({ id }) => id === teamFrom)?.id ?? (teamFrom === STANDARD_TEAM ? undefined : projects.at(-1)?.id);

  const open = async (project: { rootPath: string; name?: string; baseBranch?: string; acceptRunsApp?: true }) => {
    setAtSubmit(projects);
    onFinishing?.(true);
    const id = await add({ ...project, copyTeamFrom: copyFrom });
    if (id === null) {
      setAtSubmit(null);
      onFinishing?.(false);
      return;
    }
    // Without an account the chat says what to do about it.
    if (accounts.length > 0) await staffTeam(id, accounts);
    await navigate(paths.lead(id), { state: FOCUS_COMPOSER });
  };

  const form = useProjectForm({ onStale: dismiss, onCloned: rootPath => void (isOpening || open({ rootPath })) });
  const named = { rootPath: form.path, baseBranch: form.branch.trim() || undefined };
  const { found, checking, check } = useFolderCheck(isLocal === true && !isOpening, named, refuse);

  const need = setup && missingNeed(setup);
  // On the first start an agent is not missing: it was offered a moment ago.
  const notices = [
    ...(need && (!isFirst || need === 'setup.need_git') ? [{ text: need, to: need === 'setup.need_git' ? paths.computerSettings : paths.agents, link: need === 'setup.need_git' ? 'setup.check_computer' : 'setup.open_agents' }] : []),
    ...(!isFirst && overview && !accounts.some(account => account.enabled) ? [{ text: 'setup.no_account', to: paths.accounts, link: 'setup.open_accounts' }] : []),
  ];

  return (
    <AppFrame title={t('setup.title')} hasOwnHeading>
      <div className={cssClasses.page}>
        <div className={cssClasses.heading}>
          <h2>{t(isFirst ? 'setup.heading_first' : 'setup.heading')}</h2>
          <p>{t('setup.text')}</p>
        </div>
        {notices.map(({ text, to, link }) => (
          <p key={text} className={cssClasses.notice}>
            <CircleAlert size={16} strokeWidth={1.75} aria-hidden />
            <span>
              {t(text)} <Link to={to}>{t(link)}</Link>
            </span>
          </p>
        ))}
        <FolderCard
          form={form}
          found={found}
          checking={checking}
          problem={problem}
          isLocal={isLocal}
          opening={isOpening}
          projects={projects}
          teamFrom={copyFrom ?? STANDARD_TEAM}
          onTeamFrom={setTeamFrom}
          onCheck={() => {
            dismiss();
            check();
          }}
          onOpen={() => void open({ ...named, name: form.name.trim() || undefined, ...(problem?.reason === 'runs_app' && { acceptRunsApp: true }) })}
        />
        <CloneCard form={form} isLocal={isLocal} disabled={isOpening} />
      </div>
    </AppFrame>
  );
}

export namespace NewProject {
  export interface Props {
    /** There is no project yet. */
    isFirst?: boolean;
    /** The project is being added: the page has to stay until its accounts are saved too. */
    onFinishing?: (isFinishing: boolean) => void;
  }
}
