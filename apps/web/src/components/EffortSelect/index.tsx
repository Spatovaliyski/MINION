import type { AccountView, ModelChoice } from '@orc/contracts';
import { Select } from 'components/ui/Select';
import { useTranslation } from 'react-i18next';
import { effortLevels, effortName } from 'utils/effort';

// A select holds only text, and this stands for the provider's own choice.
const USUAL = '';

/**
 * How long one account of a role thinks. Nothing when there is nothing to choose. A saved level
 * the model doesn't have stays shown, so that saving the role again doesn't drop it unseen.
 */
export function EffortSelect({ account, model, value, isInline = false, disabled, className, onChange }: EffortSelect.Props) {
  const { t } = useTranslation();
  const levels = effortLevels(model, account.models);
  const unlisted = value !== undefined && !levels.includes(value) ? value : null;
  if (levels.length === 0 && unlisted === null) return null;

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
        { value: USUAL, label: t('team.editor.effort_usual') },
        ...levels.map(level => ({ value: level, label: effortName(level, t) })),
        ...(unlisted ? [{ value: unlisted, label: t('team.editor.effort_unlisted', { level: effortName(unlisted, t) }) }] : []),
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
    /** As words in a line. */
    isInline?: boolean;
    disabled?: boolean;
    className?: string;
    onChange: (effort: string | undefined) => void;
  }
}
