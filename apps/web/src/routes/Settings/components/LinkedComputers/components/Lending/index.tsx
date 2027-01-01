import { canBeLent, DEFAULT_LENDING, MAX_LENT_SLOTS, type LendMode, type Lending as Choice, type MachineView } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { Select } from 'components/ui/Select';
import { Switch } from 'components/ui/Switch';
import { useAction } from 'hooks/useAction';
import { useOverview } from 'hooks/useLive';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import choices from 'routes/ProjectSettings/components/shared.scss';
import { LinkService } from 'services/Link';
import cssClasses from './Lending.scss';

const MODES: readonly LendMode[] = ['off', 'checks', 'custom'];
const SLOTS = Array.from({ length: MAX_LENT_SLOTS }, (_, index) => ({ value: String(index + 1), label: String(index + 1) }));

/** What the simple choices mean. Rights of an earlier own choice must not stay on where nobody sees them. */
const toSend = (draft: Choice): Choice => (draft.mode === 'custom' ? draft : { ...DEFAULT_LENDING, mode: draft.mode });

const toggled = <T,>(list: readonly T[], value: T, isOn: boolean): T[] => (isOn ? [...list, value] : list.filter(other => other !== value));

function Ticks({ legend, options, chosen, onChange }: { legend: string; options: readonly { value: string; label: string; isDisabled?: boolean }[]; chosen: readonly string[]; onChange: (chosen: string[]) => void }) {
  return (
    <fieldset className={choices.files}>
      <legend className={cssClasses.legend}>{legend}</legend>
      {options.map(({ value, label, isDisabled = false }) => (
        <label key={value} className={choices.file}>
          <input type="checkbox" checked={chosen.includes(value) && !isDisabled} disabled={isDisabled} onChange={event => onChange(toggled(chosen, value, event.target.checked))} />
          <span>{label}</span>
        </label>
      ))}
    </fieldset>
  );
}

/**
 * What this computer does for one other: nothing, only checks, or an own choice. Saved as a whole, because it
 * decides whose programs run here. Mounted only while open, so each time starts with what counts now.
 */
export function Lending({ machine, others, linkSlots, onClose }: Lending.Props) {
  const { t } = useTranslation();
  const { busy, run } = useAction();
  const [service] = React.useState(() => new LinkService());
  const accounts = useOverview()?.accounts ?? [];
  const [draft, setDraft] = React.useState<Choice>(machine.lending);
  const [knowsSeveral, setKnowsSeveral] = React.useState(false);
  const formId = React.useId();
  const radioName = React.useId();
  const { name, roles, lending, running } = machine;

  const set = (change: Partial<Choice>) => setDraft(current => ({ ...current, ...change }));
  // One that was chosen and whose project is gone can still be taken away.
  const offeredRoles = [...roles, ...lending.roles.filter(role => !roles.some(known => known.name === role)).map(role => ({ name: role, title: role }))];
  const isNewMain = lending.mode === 'off' && draft.mode !== 'off' && others.length > 0;
  const unlendable = accounts.filter(account => !canBeLent(account)).map(({ id }) => id);
  // One that was chosen before this rule must not make every later choice fail.
  const lentAccounts = draft.accounts.filter(id => !unlendable.includes(id));
  const needsAccount = (draft.reports || draft.roles.length > 0) && lentAccounts.length === 0 && unlendable.length < accounts.length;

  return (
    <Dialog
      open
      title={t('linked.lending.title', { name })}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t('linked.cancel')}</Button>
          <Button type="submit" form={formId} kind="primary" loading={busy} disabled={isNewMain && !knowsSeveral}>
            {t('linked.save')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className={cssClasses.form}
        onSubmit={async event => {
          event.preventDefault();
          if (await run(() => service.lend(machine.id, toSend({ ...draft, accounts: lentAccounts }), isNewMain))) onClose();
        }}
      >
        <p className={choices.warn}>{t('linked.lending.risk', { name })}</p>
        <fieldset className={cssClasses.modes}>
          <legend className={choices.legend}>{t('linked.lending.title', { name })}</legend>
          {MODES.map(mode => (
            <label key={mode} className={choices.choice}>
              <input type="radio" name={radioName} value={mode} checked={draft.mode === mode} onChange={() => set({ mode })} />
              <span>
                <span className={choices.name}>{t(`linked.lending.${mode}`)}</span>
                <small>{t(`linked.lending.${mode}_hint`, { name })}</small>
              </span>
            </label>
          ))}
        </fieldset>
        {draft.mode === 'custom' && (
          <>
            <Select
              label={t('linked.lending.slots')}
              hint={linkSlots === null ? undefined : t('linked.lending.slots_hint', { name, count: linkSlots })}
              value={String(draft.slots)}
              options={SLOTS}
              onChange={event => set({ slots: Number(event.target.value) })}
            />
            <fieldset className={cssClasses.part}>
              <legend className={cssClasses.legend}>{t('linked.lending.kinds')}</legend>
              <Switch label={t('linked.lending.reports')} hint={t('linked.lending.reports_hint')} checked={draft.reports} onChange={reports => set({ reports })} />
            </fieldset>
            {offeredRoles.length > 0 ? (
              <Ticks
                legend={t('linked.lending.roles')}
                options={offeredRoles.map(role => ({ value: role.name, label: role.title }))}
                chosen={draft.roles}
                onChange={chosen => set({ roles: chosen })}
              />
            ) : (
              <div>
                <p className={cssClasses.legend}>{t('linked.lending.roles')}</p>
                <p className={cssClasses.hint}>{t('linked.lending.roles_none', { name })}</p>
              </div>
            )}
            {accounts.length > 0 ? (
              <div className={cssClasses.part}>
                <Ticks
                  legend={t('linked.lending.accounts')}
                  options={accounts.map(({ id, alias }) => ({ value: id, label: alias, isDisabled: unlendable.includes(id) }))}
                  chosen={draft.accounts}
                  onChange={chosen => set({ accounts: chosen })}
                />
                <p className={cssClasses.hint}>{t('linked.lending.accounts_hint')}</p>
                {unlendable.length > 0 && <p className={cssClasses.hint}>{t('linked.lending.accounts_codex')}</p>}
                {needsAccount && <p className={choices.warn}>{t('linked.lending.accounts_missing')}</p>}
              </div>
            ) : (
              <p className={cssClasses.hint}>{t('linked.lending.accounts_none')}</p>
            )}
            <fieldset className={cssClasses.part}>
              <legend className={cssClasses.legend}>{t('linked.lending.more')}</legend>
              <Switch isWarning label={t('linked.lending.full')} hint={t('linked.lending.full_hint', { name })} checked={draft.full} onChange={full => set({ full })} />
              <Switch isWarning label={t('linked.lending.foreign')} hint={t('linked.lending.foreign_hint', { name })} checked={draft.foreign} onChange={foreign => set({ foreign })} />
            </fieldset>
          </>
        )}
        {isNewMain && (
          <div className={cssClasses.part}>
            <p className={choices.warn}>{t('linked.lending.several', { names: others.map(other => other.name).join(', ') })}</p>
            <label className={choices.file}>
              <input type="checkbox" checked={knowsSeveral} onChange={event => setKnowsSeveral(event.target.checked)} />
              <span>{t('linked.lending.several_confirm', { name })}</span>
            </label>
          </div>
        )}
        {draft.mode !== 'off' && <p className={cssClasses.hint}>{t('linked.lending.wall')}</p>}
        {running.here > 0 && <p className={choices.warn}>{t('linked.lending.ends', { name })}</p>}
      </form>
    </Dialog>
  );
}

export namespace Lending {
  export interface Props {
    machine: MachineView;
    /** The others that this computer works for already. */
    others: readonly MachineView[];
    linkSlots: number | null;
    onClose: () => void;
  }
}
