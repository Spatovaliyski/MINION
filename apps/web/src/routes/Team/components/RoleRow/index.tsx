import { contactsOf, isOwnersRole, LEAD_ROLE, type AccountView, type Role } from '@orc/contracts';
import { AccountLine } from 'components/AccountLine';
import { Button } from 'components/ui/Button';
import { Menu } from 'components/ui/Menu';
import { ChevronRight } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { accountsOf } from '../../team';
import cssClasses from './RoleRow.scss';

/** Why an account can't take this role's next turn, if something about it is in the way. */
const troubleWith = (account: AccountView, role: Role): string | null => {
  if (!account.enabled) return 'team.account.paused';
  if (account.status !== 'ready') return `team.account.${account.status}`;
  if (role.access === 'write' && account.sandbox === 'needs_setup') return 'team.account.sandbox';
  return null;
};

/**
 * One role: what it may do, who does it and whom it answers to. What it is told unfolds below. A
 * narrow window has room for the name and the first account only, and the whole row opens the editor.
 */
export function RoleRow({ role, roles, accounts, isCompact, isUsed, onEdit, onDelete }: RoleRow.Props) {
  const { t } = useTranslation();
  const titleId = React.useId();
  const [isUnfolded, setUnfolded] = React.useState(false);
  const chosen = accountsOf(role, accounts);
  const isLead = role.name === LEAD_ROLE;
  const contacts = contactsOf(role, roles);

  const line = (account: AccountView | undefined, variant: 'columns' | 'compact', order?: number) => {
    const trouble = account && troubleWith(account, role);
    return (
      <AccountLine
        account={account}
        choice={role.bindings.find(binding => binding.accountId === account?.id)}
        variant={variant}
        order={order}
        trouble={trouble ? t(trouble) : undefined}
      />
    );
  };

  if (isCompact) {
    // The card draws the line between two rows on what it holds, and a button has no border to take it.
    return (
      <div>
        <button type="button" className={cssClasses.tap} onClick={onEdit}>
          <span className={cssClasses.text}>
            <span className={cssClasses.title}>{role.title}</span>
            {!role.active && <span className={cssClasses.note}>{t('team.card.off')}</span>}
            {line(chosen[0], 'compact')}
          </span>
          <ChevronRight className={cssClasses.chevron} size={16} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
    );
  }

  const items: Menu.Item[] = [
    ...(role.instructions
      ? [{ id: 'rules', label: t(isUnfolded ? 'team.card.hide_rules' : 'team.card.show_rules'), onSelect: () => setUnfolded(open => !open) }]
      : []),
    // The Manager can't be deleted, and neither can a role that tasks name.
    ...(isLead ? [] : [{ id: 'delete', label: t(isUsed ? 'team.card.delete_used' : 'team.card.delete'), danger: true, disabled: isUsed, onSelect: onDelete }]),
  ];

  // A menu whose items are all disabled takes no focus, so a keyboard can't read it. The editor says
  // why a used role stays.
  const hasMenu = items.some(item => !item.disabled);

  return (
    <div className={cssClasses.row} role="group" aria-labelledby={titleId}>
      <div className={cssClasses.who}>
        <h3 id={titleId} className={cssClasses.title}>
          {role.title}
        </h3>
        <span className={cssClasses.note}>{t(role.active ? `team.access.${role.access}` : 'team.card.off')}</span>
      </div>

      {chosen.length > 0 ? (
        <ol className={cssClasses.accounts}>
          {chosen.map((account, index) => (
            <li key={account.id}>{line(account, 'columns', index + 1)}</li>
          ))}
        </ol>
      ) : (
        <div className={cssClasses.accounts}>{line(undefined, 'columns')}</div>
      )}

      <div className={cssClasses.reports}>
        <span>{t(isLead ? 'team.card.leads' : isOwnersRole(role) ? 'team.card.reports_to_you' : 'team.card.reports_to_lead')}</span>
        {contacts.length > 0 && <span>{t('team.card.contacts', { names: contacts.map(({ title }) => title).join(', ') })}</span>}
      </div>

      <div className={cssClasses.actions}>
        <Button size="sm" kind={chosen.length > 0 ? 'ghost' : 'secondary'} aria-describedby={titleId} onClick={onEdit}>
          {t(chosen.length > 0 ? 'team.card.edit' : 'team.card.choose')}
        </Button>
        {hasMenu ? <Menu label={t('team.card.more', { name: role.title })} items={items} /> : <span className={cssClasses.noMenu} />}
      </div>

      {isUnfolded && <p className={cssClasses.rules}>{role.instructions}</p>}
    </div>
  );
}

export namespace RoleRow {
  export interface Props {
    role: Role;
    /** All of the team, to name the ones it may ask. */
    roles: readonly Role[];
    accounts: readonly AccountView[];
    isCompact: boolean;
    /** Tasks name this role, so it can't be deleted. */
    isUsed: boolean;
    onEdit: () => void;
    onDelete: () => void;
  }
}
