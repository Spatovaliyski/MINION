import type { AccountView, ProviderId, Role } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { useAction } from 'hooks/useAction';
import { useAddProject } from 'hooks/useAddProject';
import { useEnvironment } from 'hooks/useEnvironment';
import type { TFunction } from 'i18next';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { useStaffTeam } from 'routes/Team/hooks/useStaffTeam';
import { TeamService } from 'routes/Team/services/Team';
import { accountsOf } from 'routes/Team/team';
import type { ProjectData } from 'utils/liveViews';
import { backTo, paths } from 'utils/paths';
import { useTeamProposal } from '../../hooks/useTeamProposal';
import { SuggestTeam } from '../SuggestTeam';
import cssClasses from './FirstTeam.scss';

/** Who works now, in one sentence. */
const teamText = (firsts: readonly AccountView[], t: TFunction): string => {
  const providers = [...new Set(firsts.map(({ provider }) => provider))];
  const name = (provider: ProviderId) => t(`setup.program.${provider}`);
  if (providers.length === 1) return t('session.first.alone', { agent: name(providers[0]!) });
  return t('session.first.shared', { agents: providers.map(name).join(t('session.first.and')) });
};

/**
 * Below the message box of a project in which nothing has happened yet: who will do the work, and the
 * one thing that is worth changing before the first goal.
 */
export function FirstTeam({ project, roles, accounts }: FirstTeam.Props) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const { isLocal } = useEnvironment();
  // Reading the project can be refused for the same reasons as adding it.
  const { problem, refuse, dismiss } = useAddProject();
  const { busy, run } = useAction();
  const [teams] = React.useState(() => new TeamService());
  const staffTeam = useStaffTeam();
  const proposing = useTeamProposal(error => {
    // Its reason is below the dialog.
    if (refuse(error)) setSuggesting(false);
  });
  const [isSuggesting, setSuggesting] = React.useState(false);

  const enabled = accounts.filter(account => account.enabled);
  const active = roles.filter(role => role.active);
  const firsts = active.flatMap(role => accountsOf(role, accounts)[0] ?? []);

  if (!enabled.some(({ status }) => status === 'ready')) {
    return (
      <div className={cssClasses.line}>
        <p>{t(enabled.length === 0 ? 'session.first.no_agent' : 'session.first.signed_out')}</p>
        <Link className={cssClasses.link} to={paths.start} state={backTo(pathname)}>
          {t(enabled.length === 0 ? 'session.first.choose' : 'session.first.sign_in')}
        </Link>
      </div>
    );
  }

  if (firsts.length < active.length) {
    return (
      <div className={cssClasses.line}>
        <p>{t('session.first.open_roles')}</p>
        <Button size="sm" loading={busy} onClick={() => void run(() => staffTeam(project.id, accounts))}>
          {t('session.first.staff')}
        </Button>
      </div>
    );
  }

  const suggest = async () => {
    dismiss();
    // What was suggested before is still there, with the owner's changes.
    if (proposing.proposal || (await proposing.scan({ rootPath: project.rootPath, baseBranch: project.baseBranch }))) setSuggesting(true);
  };

  return (
    // One box for both, because the page centers what it holds and a dialog counts as more.
    <div>
      <div className={cssClasses.line}>
        <p>{teamText(firsts, t)}</p>
        {isLocal === true && (
          <Button size="sm" loading={proposing.scanning} onClick={() => void suggest()}>
            {t(proposing.proposal ? 'proposal.resume' : 'session.first.suggest')}
          </Button>
        )}
        {problem && (
          <p className={cssClasses.problem} role="alert">
            {t(`setup.problem.${problem.reason}`)}
          </p>
        )}
      </div>
      {isSuggesting && (
        <SuggestTeam
          proposing={proposing}
          busy={busy}
          onConfirm={async team => {
            if (!(await run(() => teams.replaceTeam(project.id, team)))) return;
            setSuggesting(false);
            // It is the team now. The next suggestion begins with a new look at the project.
            proposing.forget();
            await staffTeam(project.id, accounts);
          }}
          onClose={() => {
            setSuggesting(false);
            proposing.close();
          }}
        />
      )}
    </div>
  );
}

export namespace FirstTeam {
  export interface Props {
    project: ProjectData['project'];
    roles: readonly Role[];
    accounts: readonly AccountView[];
  }
}
