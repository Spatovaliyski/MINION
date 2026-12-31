import { AUTO_MODEL, LEAD_ROLE, TEAM_TEMPLATE, type AccountView, type Id, type NewTeam, type ProjectView, type Role } from '@orc/contracts';
import classnames from 'classnames';
import { Group } from 'components/Group';
import { ModelMenu } from 'components/ModelMenu';
import { Button } from 'components/ui/Button';
import { Select } from 'components/ui/Select';
import { Skeleton } from 'components/ui/Skeleton';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { newChoice, splitPlan, type AccountChoice } from 'routes/Team/team';
import { PROVIDER_NAMES } from 'utils/accounts';
import { splitModels } from 'utils/models';
import type { RoleAccount } from '../../hooks/useSaveAccounts';
import { useTeamRoles } from '../../hooks/useTeamRoles';
import { draftRole, planAccounts } from '../../plan';
import { Step } from '../Step';
import cssClasses from './TeamStep.scss';

// The menu holds only text, and this stands for the provider's own choice. No model id is empty.
const USUAL = '';

interface ChoiceProps {
  group: string;
  title: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChoose: () => void;
  /** A real press on it, not an arrow key that passes by. */
  onPress?: () => void;
  children?: React.ReactNode;
}

/** One team to start with. What belongs to it stands below, outside the radio's name. */
function Choice({ group, title, hint, checked, disabled, onChoose, onPress, children }: ChoiceProps) {
  return (
    <div className={classnames(cssClasses.choice, checked && cssClasses.checked)}>
      <label className={cssClasses.pick}>
        <input
          type="radio"
          name={group}
          checked={checked}
          disabled={disabled}
          onChange={onChoose}
          onClick={event => {
            if (event.detail > 0) onPress?.();
          }}
        />
        <span className={cssClasses.words}>
          <span className={cssClasses.title}>{title}</span>
          <span className={cssClasses.hint}>{hint}</span>
        </span>
      </label>
      {children && <div className={cssClasses.more}>{children}</div>}
    </div>
  );
}

/** The account a role runs on, and the model. */
function RoleChoice({ role, choice, accounts, onPick }: { role: Role; choice: AccountChoice; accounts: readonly AccountView[]; onPick: (choice: AccountChoice) => void }) {
  const { t } = useTranslation();
  const account = accounts.find(row => row.id === choice.accountId);
  const models = account?.models ?? [];
  const { latest, older } = splitModels(models);
  const usual = models.find(model => model.isDefault);
  const { model } = choice;
  const isUnlisted = model !== null && model !== AUTO_MODEL && !models.some(row => row.id === model);
  const canBeAuto = role.name !== LEAD_ROLE || model === AUTO_MODEL;
  // A paused account stays offered where the role has it already.
  const offered = accounts.filter(row => row.enabled || row.id === choice.accountId);

  return (
    <div className={cssClasses.role}>
      <span className={cssClasses.title}>{role.title}</span>
      <Select
        className={cssClasses.select}
        label={t('setup.team_step.account_of', { role: role.title })}
        hideLabel
        value={choice.accountId}
        options={offered.map(row => ({ value: row.id, label: `${row.alias} (${PROVIDER_NAMES[row.provider]})`, chosenLabel: row.alias }))}
        onChange={event => onPick(newChoice(role.name, event.target.value))}
      />
      <ModelMenu
        className={cssClasses.select}
        label={t('setup.team_step.model_of', { role: role.title })}
        hideLabel
        value={model ?? USUAL}
        options={[
          ...(canBeAuto ? [{ value: AUTO_MODEL, label: t('team.editor.model_auto'), chosenLabel: t('team.editor.model_auto_short') }] : []),
          { value: USUAL, label: usual ? t('team.editor.model_usual_named', { model: usual.name }) : t('team.editor.model_usual'), chosenLabel: t('team.editor.model_usual') },
          ...latest.map(row => ({ value: row.id, label: row.name })),
          ...(isUnlisted ? [{ value: model, label: model }] : []),
        ]}
        older={older.map(row => ({ value: row.id, label: row.name }))}
        // The effort goes with it: another model can lack that level.
        onChange={next => onPick({ accountId: choice.accountId, model: next === USUAL ? null : next })}
      />
    </div>
  );
}

/** Who does the work, and on which account. Its button is the only thing that creates anything. */
export function TeamStep({
  projects,
  accounts,
  selected,
  copyId,
  suggestion,
  picks,
  notices,
  isTooSlow,
  isSelfRun,
  busy,
  onSelect,
  onCopy,
  onPick,
  onBack,
  onSubmit,
  ...step
}: TeamStep.Props) {
  const { t } = useTranslation();
  const group = React.useId();
  const chosenRef = React.useRef<HTMLDivElement>(null);
  const teamsRef = React.useRef<HTMLDivElement>(null);
  const { team } = suggestion;
  const seenTeam = React.useRef(team);

  // The dialog or the button that was pressed is gone, so the focus has to go somewhere on purpose.
  React.useEffect(() => {
    if (seenTeam.current === team) return;
    seenTeam.current = team;
    if (team) chosenRef.current?.focus();
    else teamsRef.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
  }, [team]);

  const copied = useTeamRoles(selected === 'copy' ? copyId : null);
  const roles: readonly Role[] | null =
    selected === 'copy' ? copied.roles : selected === 'standard' ? TEAM_TEMPLATE.map(draftRole) : (team?.map(draftRole) ?? null);
  const planned = planAccounts(roles ?? [], accounts);
  const choiceOf = (name: string) => picks[name] ?? planned[name];
  const usable = accounts.filter(account => account.enabled);
  const copy = projects.find(project => project.id === copyId) ?? projects.at(-1);
  const isUnconfirmed = selected === 'suggest' && !team;

  const submit = (acceptRunsApp?: true) =>
    onSubmit(
      (roles ?? []).map(({ name }) => ({ name, choice: choiceOf(name), isChosen: name in picks })),
      acceptRunsApp,
    );

  const note = () => {
    if (!usable.length) return null;
    if (usable.length === 1) return t('setup.team_step.one_account', { alias: usable[0]!.alias });
    // A copied team keeps the accounts it has, so nothing is shared out anew.
    const isSplit = selected !== 'copy' && splitPlan(TEAM_TEMPLATE.map(draftRole), accounts).length > 0;
    return t(isSplit ? 'setup.team_step.split' : 'setup.team_step.change');
  };

  const suggestHint = () => {
    if (team) return team.map(role => role.title).join(', ');
    const { alias, branch } = suggestion;
    if (branch === null) return t('setup.team_step.suggest_unread');
    return alias ? t('setup.team_step.suggest_asks', { branch, alias }) : t('setup.team_step.suggest_looks', { branch });
  };

  return (
    <Step
      {...step}
      back={onBack}
      // Pressing it then would look like a cancel, but the project is added all the same.
      isBackDisabled={busy}
      note={isUnconfirmed ? t('setup.team_step.confirm_first') : undefined}
      action={
        <Button size="lg" kind="primary" loading={busy} disabled={isUnconfirmed || copied.loading} onClick={() => submit()}>
          {t('setup.add')}
        </Button>
      }
    >
      {notices}
      {isSelfRun && (
        <div className={cssClasses.problem} role="alert">
          <p>{t('setup.problem.runs_app')}</p>
          <Button size="sm" disabled={busy} onClick={() => submit(true)}>
            {t('setup.add_anyway')}
          </Button>
        </div>
      )}
      <div ref={teamsRef}>
        <Group title={t('setup.team_step.team')} className={cssClasses.teams}>
          {copy && (
            <Choice
              group={group}
              title={t('setup.team_of', { name: copy.name })}
              hint={(selected === 'copy' && copied.roles?.map(role => role.title).join(', ')) || t('setup.team_step.copies')}
              checked={selected === 'copy'}
              onChoose={() => onSelect('copy')}
            >
              {selected === 'copy' && projects.length > 1 ? (
                <Select
                  className={cssClasses.select}
                  label={t('setup.team_step.from')}
                  hideLabel
                  value={copy.id}
                  options={projects.map(project => ({ value: project.id, label: project.name }))}
                  onChange={event => onCopy(event.target.value)}
                />
              ) : null}
            </Choice>
          )}
          <Choice
            group={group}
            title={t('setup.team_step.standard')}
            hint={t('setup.team_step.standard_roles')}
            checked={selected === 'standard'}
            onChoose={() => onSelect('standard')}
          />
          <div ref={team ? chosenRef : undefined} tabIndex={team ? -1 : undefined} role={team ? 'group' : undefined} aria-label={team ? t('proposal.chosen') : undefined}>
            <Choice
              group={group}
              title={t(team ? 'proposal.chosen' : 'proposal.suggest')}
              hint={suggestHint()}
              checked={selected === 'suggest'}
              disabled={!suggestion.isPossible && !team}
              onChoose={() => onSelect('suggest')}
              onPress={team ? undefined : suggestion.onOpen}
            >
              {team ? (
                <>
                  {suggestion.isChanged && <p className={cssClasses.hint}>{t('proposal.unconfirmed')}</p>}
                  <Button size="sm" onClick={suggestion.onOpen}>
                    {t('proposal.change')}
                  </Button>
                  <Button size="sm" kind="ghost" onClick={suggestion.onDiscard}>
                    {t('proposal.discard')}
                  </Button>
                </>
              ) : // An answer may have cost quota, so the way back to it stays in sight.
              selected === 'suggest' || suggestion.hasAnswer ? (
                <Button size="sm" loading={suggestion.isLooking} onClick={suggestion.onOpen}>
                  {t(suggestion.hasAnswer ? 'proposal.resume' : 'proposal.suggest')}
                </Button>
              ) : null}
            </Choice>
          </div>
        </Group>
      </div>
      {isTooSlow && (
        <p className={cssClasses.problem} role="status">
          {t('setup.problem.too_slow')}
        </p>
      )}
      {usable.length > 0 && !isUnconfirmed && (
        <Group title={t('setup.team_step.accounts')} description={note()}>
          {roles === null && copied.loading && <Skeleton shape="row" />}
          {roles?.map(role => {
            const choice = choiceOf(role.name);
            return choice ? <RoleChoice key={role.name} role={role} choice={choice} accounts={accounts} onPick={next => onPick(role.name, next)} /> : null;
          })}
          {selected === 'copy' && !copied.loading && copied.roles === null && <p className={cssClasses.text}>{t('setup.team_step.copies')}</p>}
        </Group>
      )}
    </Step>
  );
}

export namespace TeamStep {
  export type Selected = 'copy' | 'standard' | 'suggest';
  export interface Suggestion {
    /** The confirmed one. */
    team: NewTeam | null;
    /** The suggestion was changed after it was confirmed. */
    isChanged: boolean;
    /** The folder was read, so there is something to suggest from. */
    isPossible: boolean;
    /** There is an answer that waits to be looked at. */
    hasAnswer: boolean;
    /** The folder is being read again before the dialog opens. */
    isLooking: boolean;
    /** The base branch that was read. */
    branch: string | null;
    /** The account that would be asked. */
    alias: string | null;
    onOpen: () => void;
    onDiscard: () => void;
  }
  export interface Props extends Pick<Step.Props, 'heading' | 'isMoved'> {
    projects: readonly ProjectView[];
    accounts: readonly AccountView[];
    selected: Selected;
    /** The project whose team is copied. */
    copyId: Id | null;
    suggestion: Suggestion;
    /** What the owner chose, by role name. */
    picks: Readonly<Record<string, AccountChoice>>;
    notices?: React.ReactNode;
    isTooSlow: boolean;
    /** Adding was refused because MINION runs from the folder. */
    isSelfRun: boolean;
    busy: boolean;
    onSelect: (selected: Selected) => void;
    onCopy: (projectId: Id) => void;
    onPick: (role: string, choice: AccountChoice) => void;
    onBack: () => void;
    onSubmit: (accounts: RoleAccount[], acceptRunsApp?: true) => void;
  }
}
