import { AUTO_EFFORT, type AccountView, type ModelChoice } from '@orc/contracts';
import { Select } from 'components/ui/Select';
import { useTranslation } from 'react-i18next';
import { effortLabel, effortLevels, effortName } from 'utils/effort';

// A select holds only text, and this stands for the provider's own choice.
const USUAL = '';

/**
 * How long one account of a role thinks. Nothing when there is nothing to choose. A saved level
 * the model doesn't have stays shown, so that saving the role again doesn't drop it unseen.
 */
export function EffortSelect({ account, model, value, canBeAuto, isOwners, isInline = false, disabled, className, onChange }: EffortSelect.Props) {
  const { t } = useTranslation();
  const levels = effortLevels(model, account.models);
  const isAuto = value === AUTO_EFFORT;
  const unlisted = value !== undefined && !isAuto && !levels.some(({ id }) => id === value) ? value : null;
  if (levels.length === 0 && value === undefined) return null;

  return (
    <Select
      look={isInline ? 'text' : 'field'}
      className={className}
      label={t('team.editor.effort')}
      hideLabel
      aria-label={t('team.editor.effort_of', { name: account.alias })}
      value={value ?? USUAL}
      disabled={disabled}
      options={[
        ...(canBeAuto || isAuto
          ? [{ value: AUTO_EFFORT, label: t(isOwners ? 'team.editor.model_auto_yours' : 'team.editor.model_auto'), chosenLabel: t('team.editor.effort_auto_short') }]
          : []),
        { value: USUAL, label: t('team.editor.effort_usual') },
        ...levels.map(level => ({ value: level.id, label: effortLabel(level, t), chosenLabel: level.name })),
        ...(unlisted ? [{ value: unlisted, label: t('team.editor.effort_unlisted', { level: effortName(unlisted, model, account.models) }) }] : []),
      ]}
      onChange={event => onChange(event.target.value === USUAL ? undefined : event.target.value)}
    />
  );
}

export namespace EffortSelect {
  export interface Props {
    account: AccountView;
    /** The model chosen for this account, which decides the levels. */
    model: ModelChoice;
    /** Undefined: as the provider usually does. */
    value: string | undefined;
    /** As in `ModelSelect`, like `isOwners`. */
    canBeAuto: boolean;
    isOwners: boolean;
    /** As words in a line. */
    isInline?: boolean;
    disabled?: boolean;
    className?: string;
    onChange: (effort: string | undefined) => void;
  }
}
