import { AUTO_EFFORT, AUTO_MODEL, bindingClash, isOwnersRole, LEAD_ROLE, type AccountView, type ModelChoice, type ReportsTo, type Role, type RoleAccess, type RoleInput } from '@orc/contracts';
import classnames from 'classnames';
import { AccountLine } from 'components/AccountLine';
import { EffortSelect } from 'components/EffortSelect';
import { ModelSelect } from 'components/ModelSelect';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { IconButton } from 'components/ui/IconButton';
import { Menu } from 'components/ui/Menu';
import { SegmentedControl } from 'components/ui/SegmentedControl';
import { TextArea } from 'components/ui/TextArea';
import { TextField } from 'components/ui/TextField';
import { ArrowDown, ArrowUp, Check, Plus, X } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { PROVIDER_NAMES } from 'utils/accounts';
import { effortLevels, keptEffort } from 'utils/effort';
import { paths } from 'utils/paths';
import { accountsOf, newChoice, toBindings, type AccountChoice } from '../../team';
import cssClasses from './RoleEditor.scss';

const ICON = { size: 14, strokeWidth: 1.75, 'aria-hidden': true } as const;

/** The ordered accounts of a role. Buttons, not dragging, so keyboard and touch work the same. */
function Assignment({ roleName, isOwners, choices, accounts, onChange }: AssignmentProps) {
  const { t } = useTranslation();
  const chosen = choices.flatMap(choice => {
    const account = accounts.find(row => row.id === choice.accountId);
    return account ? [{ account, model: choice.model, effort: choice.effort }] : [];
  });
  const free = accounts.filter(account => !choices.some(choice => choice.accountId === account.id));
  const clash = bindingClash(chosen.map(({ account }) => account));
  // What holds for every row is said once below them. An account without a list of models says why instead.
  const hasAuto = chosen.some(({ account, model }) => model === AUTO_MODEL && account.models.length > 0);
  const hasEffort = chosen.some(({ account, model, effort }) => effort !== undefined || effortLevels(model, account.models).length > 0);

  const hasAutoEffort = chosen.some(({ effort }) => effort === AUTO_EFFORT);

  const move = (from: number, to: number) => {
    const next = [...choices];
    next.splice(to, 0, ...next.splice(from, 1));
    onChange(next);
  };

  const change = (accountId: string, patch: Partial<AccountChoice>) =>
    onChange(choices.map(choice => (choice.accountId === accountId ? { ...choice, ...patch } : choice)));

  const setModel = (account: AccountView, model: ModelChoice, effort: string | undefined) => change(account.id, { model, effort: keptEffort(effort, model, account.models) });

  return (
    <fieldset className={classnames(cssClasses.group, cssClasses.assignment)}>
      <legend>{t('team.editor.accounts')}</legend>
      <p className={cssClasses.hint}>{t('team.editor.accounts_hint')}</p>
      {accounts.length === 0 && (
        <p className={cssClasses.hint}>
          {t('team.no_accounts')} <Link to={paths.settings}>{t('team.open_settings')}</Link>
        </p>
      )}
      {chosen.length > 0 && (
        <div className={cssClasses.rows}>
          <ol className={cssClasses.list}>
            {chosen.map(({ account, model, effort }, index) => (
              <li key={account.id}>
                <AccountLine className={cssClasses.account} variant="stacked" account={account} order={index + 1} />
                <ModelSelect
                  className={cssClasses.model}
                  account={account}
                  value={model}
                  canBeAuto={roleName !== LEAD_ROLE}
                  isOwners={isOwners}
                  onChange={next => setModel(account, next, effort)}
                />
                <EffortSelect
                  className={cssClasses.effort}
                  account={account}
                  model={model}
                  value={effort}
                  canBeAuto={roleName !== LEAD_ROLE}
                  isOwners={isOwners}
                  onChange={next => change(account.id, { effort: next })}
                />
                <span className={cssClasses.moves}>
                  <IconButton label={t('team.editor.up', { name: account.alias })} icon={<ArrowUp {...ICON} />} disabled={index === 0} onClick={() => move(index, index - 1)} />
                  <IconButton
                    label={t('team.editor.down', { name: account.alias })}
                    icon={<ArrowDown {...ICON} />}
                    disabled={index === chosen.length - 1}
                    onClick={() => move(index, index + 1)}
                  />
                  <IconButton
                    label={t('team.editor.remove', { name: account.alias })}
                    icon={<X {...ICON} />}
                    onClick={() => onChange(choices.filter(choice => choice.accountId !== account.id))}
                  />
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {(free.length > 0 || hasAuto || hasEffort) && (
        <div className={cssClasses.below}>
          {free.length > 0 && (
            <Menu
              label={t('team.editor.add_account')}
              align="start"
              buttonClassName={cssClasses.add}
              trigger={
                <>
                  <Plus {...ICON} />
                  {t('team.editor.add_account')}
                </>
              }
              items={free.map(account => ({
                id: account.id,
                label: `${account.alias} (${PROVIDER_NAMES[account.provider]})`,
                onSelect: () => onChange([...choices, newChoice(roleName, account.id)]),
              }))}
            />
          )}
          {(hasAuto || hasEffort) && (
            <div className={cssClasses.notes}>
              {hasAuto && <p>{t(isOwners ? 'team.editor.model_auto_yours_hint' : 'team.editor.model_auto_hint')}</p>}
              {hasEffort && <p>{t('team.editor.effort_hint')}</p>}
              {hasAutoEffort && <p>{t(isOwners ? 'team.editor.effort_auto_yours_hint' : 'team.editor.effort_auto_hint')}</p>}
            </div>
          )}
        </div>
      )}
      {clash && (
        <p className={cssClasses.error} role="alert">
          {t(`team.editor.clash_${clash[0].auth}`, { first: clash[0].alias, second: clash[1].alias, provider: PROVIDER_NAMES[clash[0].provider] })}
        </p>
      )}
    </fieldset>
  );
}

interface AssignmentProps {
  roleName: string;
  isOwners: boolean;
  choices: AccountChoice[];
  accounts: readonly AccountView[];
  onChange: (choices: AccountChoice[]) => void;
}

/** Whom the role may ask directly while it works. */
function Contacts({ others, chosen, onChange }: ContactsProps) {
  const { t } = useTranslation();
  return (
    <fieldset className={cssClasses.group}>
      <legend>{t('team.editor.contacts')}</legend>
      <div className={cssClasses.toggles}>
        {others.map(({ name, title }) => {
          const isChosen = chosen.includes(name);
          const Mark = isChosen ? Check : Plus;
          return (
            <label key={name} className={cssClasses.toggle}>
              <input
                type="checkbox"
                checked={isChosen}
                onChange={event => onChange(event.target.checked ? [...chosen, name] : chosen.filter(other => other !== name))}
              />
              <span>
                <Mark {...ICON} />
                {title}
              </span>
            </label>
          );
        })}
      </div>
      <p className={cssClasses.hint}>{t('team.editor.contacts_hint')}</p>
    </fieldset>
  );
}

interface ContactsProps {
  others: readonly Role[];
  /** Names of roles. */
  chosen: readonly string[];
  onChange: (names: string[]) => void;
}

/** A switch with its name above it. */
function Choice<T extends string>({ hint, ...rest }: SegmentedControl.Props<T> & { hint?: string }) {
  return (
    <div className={cssClasses.choice}>
      {/* The switch names itself only to screen readers. */}
      <span className={cssClasses.label} aria-hidden>
        {rest.label}
      </span>
      <SegmentedControl {...rest} className={cssClasses.switch} />
      {hint && <p className={cssClasses.hint}>{hint}</p>}
    </div>
  );
}

/** Edits one role. Nothing changes until it is saved. */
export function RoleEditor({ role, roles, accounts, busy, isUsed, onSave, onDelete, onClose }: RoleEditor.Props) {
  const { t } = useTranslation();
  const formId = React.useId();
  const usedId = React.useId();
  const [title, setTitle] = React.useState(role.title);
  const [access, setAccess] = React.useState<RoleAccess>(role.access);
  // Null until the owner changes them here. They decide who may merge, so an editor that was opened
  // before they were changed on another page shows the new ones and never saves the old ones.
  const [newReportsTo, setReportsTo] = React.useState<ReportsTo | null>(null);
  const [newContacts, setContacts] = React.useState<string[] | null>(null);
  const [instructions, setInstructions] = React.useState(role.instructions);
  const [choices, setChoices] = React.useState<AccountChoice[]>(() =>
    accountsOf(role, accounts).map(({ id }) => {
      const { model, effort } = role.bindings.find(binding => binding.accountId === id)!;
      return { accountId: id, model, effort };
    }),
  );

  const isLead = role.name === LEAD_ROLE;
  const others = roles.filter(({ name }) => name !== LEAD_ROLE && name !== role.name);
  const saved = roles.find(({ name }) => name === role.name) ?? role;
  const reportsTo = newReportsTo ?? saved.reportsTo;
  const contacts = newContacts ?? saved.contacts;
  const isOwners = isOwnersRole({ name: role.name, reportsTo });
  const chosen = choices.flatMap(choice => accounts.find(account => account.id === choice.accountId) ?? []);
  const isValid = title.trim() !== '' && !bindingClash(chosen);

  return (
    <Dialog
      open
      placement="large"
      title={role.title ? t('team.editor.title', { name: role.title }) : t('team.add.new_title')}
      onClose={onClose}
      actions={
        <>
          {onDelete && (
            <span className={classnames(cssClasses.delete, isUsed && cssClasses.used)}>
              <Button kind="danger" disabled={isUsed} aria-describedby={isUsed ? usedId : undefined} onClick={onDelete}>
                {t('team.delete.confirm')}
              </Button>
              {isUsed && (
                <span id={usedId} className={cssClasses.hint}>
                  {t('team.editor.delete_used')}
                </span>
              )}
            </span>
          )}
          <Button onClick={onClose}>{t('team.cancel')}</Button>
          <Button type="submit" form={formId} kind="primary" loading={busy} disabled={!isValid}>
            {t('team.editor.save')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className={cssClasses.form}
        onSubmit={event => {
          event.preventDefault();
          if (!isValid) return;
          onSave({ title: title.trim(), access, instructions, bindings: toBindings(choices), reportsTo: newReportsTo ?? undefined, contacts: newContacts ?? undefined });
        }}
      >
        <div className={cssClasses.settings}>
          <TextField label={t('team.editor.name')} maxLength={40} value={title} onChange={event => setTitle(event.target.value)} />
          {isLead ? (
            <p className={cssClasses.hint}>{t('team.editor.lead_reads')}</p>
          ) : (
            <>
              <Choice
                label={t('team.editor.access')}
                options={[
                  { value: 'write', label: t('team.access.write') },
                  { value: 'read', label: t('team.access.read') },
                ]}
                value={access}
                onChange={setAccess}
              />
              <Choice
                label={t('team.editor.reports_to')}
                options={[
                  { value: 'lead', label: t('team.editor.reports_lead') },
                  { value: 'owner', label: t('team.editor.reports_owner') },
                ]}
                value={reportsTo}
                onChange={setReportsTo}
                hint={t(`team.editor.reports_${reportsTo}_hint_${access}`)}
              />
            </>
          )}
          {others.length > 0 && <Contacts others={others} chosen={contacts} onChange={setContacts} />}
        </div>
        <div className={cssClasses.work}>
          <Assignment
            roleName={role.name}
            isOwners={isOwners}
            choices={choices}
            accounts={accounts.filter(account => account.enabled || choices.some(choice => choice.accountId === account.id))}
            onChange={setChoices}
          />
          <TextArea
            className={cssClasses.rules}
            label={t('team.editor.rules')}
            hint={t('team.editor.rules_hint')}
            rows={7}
            maxLength={20_000}
            value={instructions}
            onChange={event => setInstructions(event.target.value)}
          />
        </div>
      </form>
    </Dialog>
  );
}

export namespace RoleEditor {
  export interface Props {
    role: Omit<Role, 'projectId'>;
    /** All of the team, for the ones it may ask. */
    roles: readonly Role[];
    accounts: readonly AccountView[];
    busy: boolean;
    /** Tasks name this role, so it can't be deleted. */
    isUsed: boolean;
    onSave: (input: RoleInput) => void;
    /** Left out for a new role and for the Manager, which can't be deleted. */
    onDelete?: () => void;
    onClose: () => void;
  }
}
