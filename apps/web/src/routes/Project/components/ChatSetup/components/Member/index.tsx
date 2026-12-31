import { LEAD_ROLE, type AccountView, type Role } from '@orc/contracts';
import classnames from 'classnames';
import { Switch } from 'components/ui/Switch';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useTeamActions } from 'routes/Team/hooks/useTeamActions';
import { toInput } from 'routes/Team/team';
import { AgentChoices } from '../AgentChoices';
import cssClasses from './Member.scss';

/** One of the team: whether it works, and how. Every choice is saved at once. */
export function Member({ role, accounts, isOnline }: Member.Props) {
  const { t } = useTranslation();
  const titleId = React.useId();
  // Its own, so that only the controls of this one wait while it is saved.
  const { busy, saveRoles } = useTeamActions(role.projectId);
  const disabled = busy || !isOnline;

  return (
    <li className={classnames(cssClasses.member, !role.active && cssClasses.off)} role="group" aria-labelledby={titleId}>
      <div className={cssClasses.who}>
        <span className={cssClasses.switch}>
          {/* The Manager can't be switched off, so it has nothing here. */}
          {role.name !== LEAD_ROLE && (
            <Switch
              label={t('chatSetup.switch', { name: role.title })}
              hideLabel
              checked={role.active}
              disabled={disabled}
              onChange={active => void saveRoles([{ name: role.name, role: { ...toInput(role), active } }])}
            />
          )}
        </span>
        <span id={titleId} className={cssClasses.title}>
          {role.title}
        </span>
      </div>
      <AgentChoices role={role} accounts={accounts} inColumns disabled={disabled} onChange={input => void saveRoles([{ name: role.name, role: input }])} />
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
