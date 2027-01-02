import { LEAD_ROLE, type AccountView, type Role } from '@orc/contracts';
import classnames from 'classnames';
import { ProviderTile } from 'components/ProviderTile';
import { Switch } from 'components/ui/Switch';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useTeamActions } from 'routes/Team/hooks/useTeamActions';
import { accountsOf, toInput } from 'routes/Team/team';
import { AgentChoices } from '../AgentChoices';
import cssClasses from './Member.scss';

/** One of the team: whether it works, and how. Every choice is saved at once. */
export function Member({ role, accounts, isOnline }: Member.Props) {
  const { t } = useTranslation();
  const titleId = React.useId();
  // Its own, so that only the controls of this one wait while it is saved.
  const { busy, saveRoles } = useTeamActions(role.projectId);
  const disabled = busy || !isOnline;
  const [account] = accountsOf(role, accounts);

  return (
    <li className={classnames(cssClasses.member, !role.active && cssClasses.off)} role="group" aria-labelledby={titleId}>
      <div className={cssClasses.who}>
        {/* The account beside it says whose agent this is. */}
        <span className={cssClasses.face}>{account && <ProviderTile provider={account.provider} />}</span>
        <span id={titleId} className={cssClasses.title} title={role.title}>
          {role.title}
        </span>
      </div>
      <div className={cssClasses.choices}>
        <AgentChoices role={role} accounts={accounts} inColumns disabled={disabled} onChange={input => void saveRoles([{ name: role.name, role: input }])} />
      </div>
      <div className={cssClasses.switch}>
        {role.name === LEAD_ROLE ? (
          <span className={cssClasses.always}>{t('chatSetup.always')}</span>
        ) : (
          <Switch
            label={t('chatSetup.switch', { name: role.title })}
            hideLabel
            checked={role.active}
            disabled={disabled}
            onChange={active => void saveRoles([{ name: role.name, role: { ...toInput(role), active } }])}
          />
        )}
      </div>
    </li>
  );
}

export namespace Member {
  export interface Props {
    role: Role;
    accounts: readonly AccountView[];
    isOnline: boolean;
  }
}
