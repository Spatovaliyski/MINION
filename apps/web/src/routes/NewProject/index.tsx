import { OrcError, slowScanSchema, type Id, type NewTeam, type ProjectView } from '@orc/contracts';
import { useAddProject } from 'hooks/useAddProject';
import { useEnvironment } from 'hooks/useEnvironment';
import { useOverview } from 'hooks/useLive';
import { useSetup } from 'hooks/useSetup';
import { AppFrame } from 'layouts/AppFrame';
import { CircleAlert } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import type { AccountChoice } from 'routes/Team/team';
import { FOCUS_COMPOSER, paths } from 'utils/paths';
import { AccountStep } from './components/AccountStep';
import { ComputerStep } from './components/ComputerStep';
import { ProjectStep } from './components/ProjectStep';
import { SetupFrame } from './components/SetupFrame';
import { SuggestTeam } from './components/SuggestTeam';
import { TeamStep } from './components/TeamStep';
import { useProjectForm } from './hooks/useProjectForm';
import { useSaveAccounts, type RoleAccount } from './hooks/useSaveAccounts';
import { teamOf, useTeamProposal } from './hooks/useTeamProposal';
import { missingNeed } from './plan';
import cssClasses from './NewProject.scss';

const FIRST_STEPS: readonly SetupFrame.StepName[] = ['computer', 'account', 'project', 'team'];
/** The computer and an account are set up by then, or a line at the top says what lacks. */
const LATER_STEPS: readonly SetupFrame.StepName[] = ['project', 'team'];

/**
 * Sets up a project in steps: a repository that is in a folder, one that is cloned first, or one
 * made of a folder, and then its team. Nothing is created before the last button. The first start
 * has two steps more, for the PC and an account, and a frame of its own.
 */
export function NewProject({ isFirst = false, onFinishing }: NewProject.Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const overview = useOverview();
  /** The projects as the last button found them. The one it adds is listed before the page is left. */
  const [atSubmit, setAtSubmit] = React.useState<readonly ProjectView[] | null>(null);
  const isFinishing = atSubmit !== null;
  const projects = atSubmit ?? overview?.projects ?? [];
  const accounts = overview?.accounts ?? [];
  const { isLocal } = useEnvironment();
  const computer = useSetup();
  const { adding, problem, add, refuse, dismiss } = useAddProject();
  const saveAccounts = useSaveAccounts();
  const steps = isFirst ? FIRST_STEPS : LATER_STEPS;
  const [step, setStep] = React.useState(steps[0]!);
  const [isMoved, setMoved] = React.useState(false);
  const [isSuggesting, setSuggesting] = React.useState(false);
  /** A suggestion that the owner has confirmed. */
  const [team, setTeam] = React.useState<NewTeam | null>(null);
  const [isSuggestSelected, setSuggestSelected] = React.useState(false);
  // Undefined until chosen: then the latest project's team, which is how the owner works now.
  const [teamFrom, setTeamFrom] = React.useState<'copy' | 'standard'>();
  const [copyFrom, setCopyFrom] = React.useState<Id>();
  const [picks, setPicks] = React.useState<Record<string, AccountChoice>>({});
  /** The dialog has shown what was read, so the folder may have changed since. */
  const isShown = React.useRef(false);

  const go = (next: SetupFrame.StepName) => {
    if (next === step) return;
    // A dialog that was still waiting for the folder must not open later.
    setSuggesting(false);
    setStep(next);
    setMoved(true);
  };

  const proposing = useTeamProposal(error => {
    // What the owner can correct is shown beside the folder, which the open dialog would cover.
    if (!refuse(error)) return;
    setSuggesting(false);
    // A project that takes too long to read can still be added, without a suggestion.
    go(error instanceof OrcError && slowScanSchema.safeParse(error.details).success ? 'team' : 'project');
  });

  /** The old answers are about something else now, a suggested team included. */
  const startOver = () => {
    dismiss();
    proposing.forget();
    setTeam(null);
    setSuggestSelected(false);
  };

  const form = useProjectForm(startOver);
  const copyId = projects.find(project => project.id === copyFrom)?.id ?? projects.at(-1)?.id ?? null;
  const selected: TeamStep.Selected = isSuggestSelected ? 'suggest' : copyId !== null && teamFrom !== 'standard' ? 'copy' : 'standard';

  // Only the daemon's answer to adding it says some things, such as that it was added before.
  React.useEffect(() => {
    if (problem && step === 'team' && problem.reason !== 'runs_app' && problem.reason !== 'too_slow') go('project');
  }, [problem]);

  /** What is still being read is dropped, so that its answer can't move the page any more. */
  const drop = () => {
    if (proposing.scanning) proposing.close();
  };

  const back = (to: SetupFrame.StepName) => {
    drop();
    go(to);
  };

  const scan = () => {
    isShown.current = false;
    return proposing.scan({ rootPath: form.path, baseBranch: form.branch.trim() || undefined });
  };

  const check = async () => {
    dismiss();
    // Scanning again would throw away a suggestion, which may have cost quota. Without one, the
    // folder or the accounts may be others by now.
    if (proposing.proposal !== null || (await scan())) go('team');
  };

  const suggest = () => {
    dismiss();
    setSuggestSelected(true);
    setSuggesting(true);
    // The owner may have committed something or signed in since the dialog was open.
    if (proposing.proposal === null && isShown.current) void scan();
    isShown.current = true;
  };

  const finish = (isBusy: boolean) => {
    setAtSubmit(isBusy ? projects : null);
    onFinishing?.(isBusy);
  };

  const submit = async (wanted: RoleAccount[], acceptRunsApp?: true) => {
    finish(true);
    const id = await add({
      rootPath: form.path,
      name: form.name.trim() || undefined,
      baseBranch: form.branch.trim() || undefined,
      copyTeamFrom: selected === 'copy' ? (copyId ?? undefined) : undefined,
      team: selected === 'suggest' ? (team ?? undefined) : undefined,
      acceptRunsApp,
    });
    if (id === null) return finish(false);
    // A team that can't work yet is assigned first; otherwise the next thing is a goal.
    if (await saveAccounts(id, wanted, accounts)) await navigate(paths.lead(id), { state: FOCUS_COMPOSER });
    else await navigate(paths.team(id), { state: { isNewProject: true } });
  };

  const heading = {
    title: t(step === 'project' && !isFirst ? 'setup.steps.project.title_next' : `setup.steps.${step}.title`),
    text: t(`setup.steps.${step}.text`),
  };
  const shared = { heading: isFirst ? heading : undefined, isMoved };

  const need = computer.setup && missingNeed(computer.setup);
  const notices = !isFirst && (
    <>
      {need && (
        <p className={cssClasses.notice}>
          <CircleAlert size={16} strokeWidth={1.75} aria-hidden />
          <span>
            {t(need)} {need === 'setup.need_git' ? <Link to={paths.computerSettings}>{t('setup.check_computer')}</Link> : <Link to={paths.agents}>{t('setup.open_agents')}</Link>}
          </span>
        </p>
      )}
      {overview && !accounts.some(account => account.enabled) && (
        <p className={cssClasses.notice}>
          <CircleAlert size={16} strokeWidth={1.75} aria-hidden />
          <span>
            {t('setup.no_account')} <Link to={paths.accounts}>{t('setup.open_accounts')}</Link>
          </span>
        </p>
      )}
    </>
  );

  const body = () => {
    if (step === 'computer') return <ComputerStep {...shared} computer={computer} onNext={() => go('account')} />;
    if (step === 'account') {
      return <AccountStep {...shared} programs={computer.setup?.programs ?? []} onInstalled={computer.refetch} accounts={accounts} onBack={() => go('computer')} onNext={() => go('project')} />;
    }
    if (step === 'project') {
      return (
        <ProjectStep
          {...shared}
          form={form}
          foundBranch={proposing.found?.branch ?? null}
          problem={problem}
          checking={proposing.scanning}
          notices={notices}
          onBack={
            isFirst
              ? () => {
                  // A commit that is being made goes on, but its list must not be open again on the way back.
                  if (form.isCommitting) {
                    form.setCommitting(false);
                    dismiss();
                  }
                  back('account');
                }
              : undefined
          }
          onContinue={() => void check()}
        />
      );
    }
    return (
      <TeamStep
        {...shared}
        projects={projects}
        accounts={accounts}
        selected={selected}
        copyId={copyId}
        suggestion={{
          team,
          isChanged: team !== null && JSON.stringify(teamOf(proposing.roles)) !== JSON.stringify(team),
          isPossible: proposing.found !== null && isLocal === true,
          hasAnswer: proposing.proposal !== null,
          isLooking: proposing.scanning,
          branch: proposing.found?.branch ?? null,
          alias: proposing.found?.account?.alias ?? null,
          onOpen: suggest,
          onDiscard: () => {
            setTeam(null);
            setSuggestSelected(false);
          },
        }}
        picks={picks}
        notices={notices}
        isTooSlow={problem?.reason === 'too_slow'}
        isSelfRun={problem?.reason === 'runs_app'}
        busy={adding || isFinishing}
        onSelect={next => {
          setSuggestSelected(next === 'suggest');
          if (next === 'suggest') return;
          setTeamFrom(next);
          setSuggesting(false);
          drop();
        }}
        onCopy={setCopyFrom}
        onPick={(role, choice) => setPicks(current => ({ ...current, [role]: choice }))}
        onBack={() => back('project')}
        onSubmit={(wanted, acceptRunsApp) => void submit(wanted, acceptRunsApp)}
      />
    );
  };

  const content = (
    <>
      {/* Keyed, so that each step starts fresh and takes the focus. */}
      <React.Fragment key={step}>{body()}</React.Fragment>
      {/* Not before the folder is read again: the old facts would be replaced under the eyes. */}
      {isSuggesting && !proposing.scanning && (
        <SuggestTeam
          proposing={proposing}
          onConfirm={next => {
            setTeam(next);
            setSuggesting(false);
          }}
          onClose={() => {
            setSuggesting(false);
            proposing.close();
            // Looked and not taken: the choice from before counts again.
            if (!team) setSuggestSelected(false);
          }}
        />
      )}
    </>
  );

  if (isFirst) {
    return (
      <SetupFrame steps={steps} current={step}>
        {content}
      </SetupFrame>
    );
  }
  return (
    <AppFrame title={heading.title} description={heading.text} place={t('setup.title')}>
      {content}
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
