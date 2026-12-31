import { AUTO_MODEL, type AccountView, type ModelChoice } from '@orc/contracts';
import { ModelMenu } from 'components/ModelMenu';
import { useTranslation } from 'react-i18next';
import { splitModels } from 'utils/models';

// The menu holds only text, and this stands for the provider's own choice. No model id is empty.
const USUAL = '';

/** Why there is nothing to choose from yet. */
const emptyListHint = (account: AccountView) => (account.status === 'ready' ? 'team.editor.model_unknown' : 'team.editor.model_signed_out');

/** The model of one account in a role. A saved one stays chosen when the list lacks it: a provider can take more names than it lists. */
export function ModelSelect({ account, value, canBeAuto, isOwners, isInline = false, disabled, className, onChange }: ModelSelect.Props) {
  const { t } = useTranslation();
  const { models } = account;
  const { latest, older } = splitModels(models);
  const usual = models.find(model => model.isDefault);
  const listed = models.find(model => model.id === value);
  const unlisted = value !== null && value !== AUTO_MODEL && !listed ? value : null;

  // Only what is about this row. What Auto means is said once for all rows.
  const hint = models.length === 0 ? t(emptyListHint(account)) : (!isInline && listed?.description) || undefined;

  return (
    <ModelMenu
      look={isInline ? 'text' : 'field'}
      className={className}
      label={t('team.editor.model')}
      hideLabel
      name={t('team.editor.model_of', { name: account.alias })}
      hint={hint}
      value={value ?? USUAL}
      disabled={disabled}
      options={[
        ...(canBeAuto || value === AUTO_MODEL
          ? [{ value: AUTO_MODEL, label: t(isOwners ? 'team.editor.model_auto_yours' : 'team.editor.model_auto'), chosenLabel: t('team.editor.model_auto_short') }]
          : []),
        { value: USUAL, label: usual ? t('team.editor.model_usual_named', { model: usual.name }) : t('team.editor.model_usual'), chosenLabel: (isInline && usual?.name) || t('team.editor.model_usual') },
        ...latest.map(model => ({ value: model.id, label: model.name })),
        // With no list at all there is nothing to say it is missing from.
        ...(unlisted ? [{ value: unlisted, label: models.length > 0 ? t('team.editor.model_unlisted', { model: unlisted }) : unlisted }] : []),
      ]}
      older={older.map(model => ({ value: model.id, label: model.name }))}
      onChange={next => onChange(next === USUAL ? null : next)}
    />
  );
}

export namespace ModelSelect {
  export interface Props {
    account: AccountView;
    value: ModelChoice;
    /** Not for the Manager: it is the one that chooses. */
    canBeAuto: boolean;
    /** Its role reports to the owner, who then chooses instead of the Manager. */
    isOwners: boolean;
    /** As words in a line: names the model that the usual one is, and leaves out what the provider says about it. */
    isInline?: boolean;
    disabled?: boolean;
    className?: string;
    onChange: (model: ModelChoice) => void;
  }
}
