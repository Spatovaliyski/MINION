import { AUTO_EFFORT, AUTO_MODEL, type AccountView, type ModelInfo, type RoleBinding } from '@orc/contracts';
import classnames from 'classnames';
import { ProviderTile } from 'components/ProviderTile';
import type { TFunction } from 'i18next';
import { CircleAlert, UserX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { PROVIDER_NAMES } from 'utils/accounts';
import { effortName } from 'utils/effort';
import { modelName } from 'utils/models';
import cssClasses from './AccountLine.scss';

type Choice = Pick<RoleBinding, 'model' | 'effort'>;

/** Which model a role runs on with this account, and how hard it thinks. */
const choiceText = ({ model, effort }: Choice, models: readonly ModelInfo[], isShort: boolean, t: TFunction): string => {
  const isNamed = model !== null && model !== AUTO_MODEL;
  const name = model === null ? t('team.card.model_usual') : model === AUTO_MODEL ? t('team.card.model_auto') : modelName(model, models);
  // A narrow card says only what differs from the usual.
  if (!effort) return isNamed && !isShort ? t('team.card.model_usual_effort', { model: name }) : name;
  const level = effort === AUTO_EFFORT ? t('team.card.effort_auto') : effortName(effort, model, models);
  if (isShort && model === null) return t('team.card.effort', { level });
  return t('team.card.model_with_effort', { model: name, level: level.toLowerCase() });
};

/** A role's account in one line. Without one, it says that the role can't work. */
export function AccountLine({ account, choice, order, variant = 'line', trouble, className }: AccountLine.Props) {
  const { t } = useTranslation();
  const classes = classnames(cssClasses.line, cssClasses[variant], className);

  if (!account) {
    const Icon = variant === 'compact' ? UserX : CircleAlert;
    return (
      <span className={classnames(classes, cssClasses.missing)}>
        <Icon className={cssClasses.icon} size={14} strokeWidth={2} aria-hidden />
        {t('team.card.no_account')}
      </span>
    );
  }

  const isStacked = variant === 'stacked';
  const provider = PROVIDER_NAMES[account.provider];
  const detail = isStacked ? provider : choice && choiceText(choice, account.models, variant === 'compact', t);
  return (
    <span className={classes}>
      {/* The list around it gives screen readers the order. */}
      {order !== undefined && (
        <span className={cssClasses.order} aria-hidden>
          {order}
        </span>
      )}
      {/* A small tile names the provider to screen readers. Hidden text would need a positioned line, which covers a link over its row. */}
      <ProviderTile provider={account.provider} size={isStacked ? 'md' : 'sm'} label={isStacked ? undefined : provider} />
      <span className={cssClasses.text}>
        <span className={cssClasses.alias}>{account.alias}</span>
        <span className={cssClasses.about}>
          {detail && <span className={cssClasses.detail}>{detail}</span>}
          {/* What is billed by use has to be seen. */}
          {account.auth === 'api_key' && <span className={cssClasses.detail}>{t('team.account.api_key')}</span>}
          {trouble && <span className={cssClasses.trouble}>{trouble}</span>}
        </span>
      </span>
    </span>
  );
}

export namespace AccountLine {
  export interface Props {
    /** Left out where the role has none. */
    account?: Pick<AccountView, 'alias' | 'provider' | 'auth' | 'models'>;
    /** The model and effort the role uses it with. */
    choice?: Choice;
    /** Its place among the accounts of the role, from 1. */
    order?: number;
    /** `compact` for a narrow card. `columns` lines the models up in a list of accounts. `stacked` has the provider under the name, beside controls that set the rest. */
    variant?: 'line' | 'columns' | 'compact' | 'stacked';
    /** Why this account can't take the next turn. */
    trouble?: string;
    className?: string;
  }
}
