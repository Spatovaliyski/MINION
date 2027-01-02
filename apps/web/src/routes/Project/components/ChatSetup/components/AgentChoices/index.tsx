import { DIRECT_ROLE, isOwnersRole, LEAD_ROLE, type AccountView, type Role, type RoleInput } from '@orc/contracts';
import classnames from 'classnames';
import { EffortSelect } from 'components/EffortSelect';
import { ModelSelect } from 'components/ModelSelect';
import { Select } from 'components/ui/Select';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { accountsOf, withFirstAccount, withFirstChoice } from 'routes/Team/team';
import { PROVIDER_NAMES } from 'utils/accounts';
import { keptEffort } from 'utils/effort';
import { paths } from 'utils/paths';
import cssClasses from './AgentChoices.scss';

/** On which account an agent works, with which model, and how long it thinks. One line, about its preferred account. */
export function AgentChoices({ role, accounts, inColumns = false, disabled, onChange }: AgentChoices.Props) {
  const { t } = useTranslation();
  const [account] = accountsOf(role, accounts);
  const choice = role.bindings.find(({ accountId }) => accountId === account?.id);
  // Auto goes by a task, and these two have none.
  const canBeAuto = role.name !== LEAD_ROLE && role.name !== DIRECT_ROLE;
  const usable = accounts.filter(({ id, enabled }) => enabled || id === account?.id);

  if (usable.length === 0) {
    return (
      <p className={cssClasses.note}>
        {t('chatSetup.no_accounts')} <Link to={paths.accounts}>{t('team.open_settings')}</Link>
      </p>
    );
  }
  return (
    <div className={classnames(cssClasses.choices, inColumns && cssClasses.columns)}>
      <Select
        look="text"
        label={t('chatSetup.account')}
        hideLabel
        aria-label={t('chatSetup.account_of', { name: role.title })}
        className={cssClasses.choice}
        // Cut off where it is long, and then read here.
        title={account?.alias}
        value={account?.id ?? ''}
        disabled={disabled}
        options={[
          ...(account ? [] : [{ value: '', label: t('chatSetup.choose_account'), disabled: true }]),
          ...usable.map(({ id, alias, provider }) => ({ value: id, label: `${alias} (${PROVIDER_NAMES[provider]})`, chosenLabel: alias })),
        ]}
        onChange={event => onChange(withFirstAccount(role, accounts, event.target.value))}
      />
      {account && choice && (
        <>
          <ModelSelect
            className={cssClasses.choice}
            account={account}
            value={choice.model}
            canBeAuto={canBeAuto}
            isOwners={isOwnersRole(role)}
            isInline
            disabled={disabled}
            onChange={model => onChange(withFirstChoice(role, accounts, { model, effort: keptEffort(choice.effort, model, account.models) }))}
          />
          <EffortSelect
            className={classnames(cssClasses.choice, cssClasses.effort)}
            account={account}
            model={choice.model}
            value={choice.effort}
            canBeAuto={canBeAuto}
            isOwners={isOwnersRole(role)}
            isInline
            disabled={disabled}
            onChange={effort => onChange(withFirstChoice(role, accounts, { model: choice.model, effort }))}
          />
        </>
      )}
    </div>
  );
}

export namespace AgentChoices {
  export interface Props {
    role: Role;
    accounts: readonly AccountView[];
    /** Each in a column of the list around it, so that they line up with those above and below. */
    inColumns?: boolean;
    disabled: boolean;
    /** The whole role with what was chosen, to be saved at once. */
    onChange: (role: RoleInput) => void;
  }
}
