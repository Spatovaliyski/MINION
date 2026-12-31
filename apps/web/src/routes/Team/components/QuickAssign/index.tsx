import type { AccountView, Role } from '@orc/contracts';
import { Group } from 'components/Group';
import { Button } from 'components/ui/Button';
import { Select } from 'components/ui/Select';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { PROVIDER_NAMES } from 'utils/accounts';
import { paths } from 'utils/paths';
import type { RoleChange } from '../../hooks/useTeamActions';
import { everyonePlan, splitPlan } from '../../team';
import cssClasses from './QuickAssign.scss';

/** One press for the whole team, shown while several roles can't work. */
export function QuickAssign({ roles, accounts, busy, onAssign }: QuickAssign.Props) {
  const { t } = useTranslation();
  const usable = accounts.filter(account => account.enabled);
  const [picked, setPicked] = React.useState('');
  // The first signed-in one, until the owner picks another.
  const accountId = usable.find(account => account.id === picked)?.id ?? (usable.find(account => account.status === 'ready') ?? usable[0])?.id;
  const split = splitPlan(roles, accounts);

  return (
    <Group title={t('team.quick.title')} description={accountId === undefined ? undefined : t('team.quick.hint')}>
      <div className={cssClasses.body}>
        {accountId === undefined ? (
          <p>
            {t('team.no_accounts')} <Link to={paths.settings}>{t('team.open_settings')}</Link>
          </p>
        ) : (
          <>
            {usable.length > 1 && (
              <Select
                className={cssClasses.account}
                label={t('team.quick.account')}
                hideLabel
                value={accountId}
                options={usable.map(account => ({ value: account.id, label: `${account.alias} (${PROVIDER_NAMES[account.provider]})` }))}
                onChange={event => setPicked(event.target.value)}
              />
            )}
            <Button disabled={busy} onClick={() => onAssign(everyonePlan(roles, accounts, accountId))}>
              {t('team.quick.everyone')}
            </Button>
            {split.length > 0 && (
              <Button disabled={busy} onClick={() => onAssign(split)}>
                {t('team.quick.split')}
              </Button>
            )}
          </>
        )}
      </div>
    </Group>
  );
}

export namespace QuickAssign {
  export interface Props {
    roles: readonly Role[];
    accounts: readonly AccountView[];
    busy: boolean;
    onAssign: (changes: RoleChange[]) => void;
  }
}
