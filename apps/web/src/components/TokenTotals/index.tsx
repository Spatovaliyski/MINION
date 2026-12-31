import type { GroupUsage, TokenGroup } from '@orc/contracts';
import classnames from 'classnames';
import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatTokens } from 'utils/quantity';
import { tokenSum } from 'utils/tokenTotals';
import cssClasses from './TokenTotals.scss';

const SCOPES = {
  goal: { summary: 'tokens.goal.summary', none: 'tokens.goal.none', hint: 'tokens.goal.hint' },
} as const;

export const TOKEN_GROUPS: Record<TokenGroup, string> = {
  lead: 'tokens.group.lead',
  review: 'tokens.group.review',
  worker: 'tokens.group.worker',
  adviser: 'tokens.group.adviser',
  direct: 'tokens.group.direct',
};

const valuesOf = (groups: readonly GroupUsage[], format = formatTokens) => {
  const { newInput, reused, output, turns, unreported } = tokenSum(groups);
  return {
    text: { newInput: format(newInput), reused: format(reused), output: format(output) },
    /** No turn has said anything, so the zeros are not numbers to show. */
    isUnknown: unreported === turns,
    unreported,
  };
};

/** One line of a table of tokens, also for the table that the project's settings show. */
export function TokenLine({ name, groups, format, className }: TokenLine.Props) {
  const { t } = useTranslation();
  const { text, isUnknown, unreported } = valuesOf(groups, format);
  return (
    <tr className={className}>
      <th scope="row">{unreported > 0 && !isUnknown ? t('tokens.partly', { name }) : name}</th>
      {isUnknown ? (
        <td colSpan={3}>{t('tokens.not_reported')}</td>
      ) : (
        <>
          <td>{text.newInput}</td>
          <td>{text.reused}</td>
          <td>{text.output}</td>
        </>
      )}
    </tr>
  );
}

export namespace TokenLine {
  export interface Props {
    name: string;
    groups: readonly GroupUsage[];
    /** How a number is written. In full without it. */
    format?: (count: number) => string;
    className?: string | undefined;
  }
}

/**
 * The tokens of a goal: one quiet line, and behind it who used them. Nothing while no
 * turn has ended. Open and closed belong to the caller, as a row of a long list is not kept.
 */
export function TokenTotals({ scope, groups, open, onToggle, className }: TokenTotals.Props) {
  const { t } = useTranslation();
  if (groups.length === 0) return null;
  const { text, isUnknown, unreported } = valuesOf(groups);
  const { summary, none, hint } = SCOPES[scope];

  return (
    <div className={classnames(cssClasses.totals, className)}>
      <button type="button" className={cssClasses.summary} aria-expanded={open} onClick={onToggle}>
        <ChevronRight size={14} strokeWidth={1.75} aria-hidden className={classnames(open && cssClasses.open)} />
        <span>
          {isUnknown ? t(none) : t(summary, text)}
          {unreported > 0 && !isUnknown && ` · ${t('tokens.incomplete')}`}
        </span>
      </button>
      {open && (
        <div className={cssClasses.details}>
          <table>
            <thead>
              <tr>
                <th scope="col">{t('tokens.who')}</th>
                <th scope="col">{t('tokens.new_input')}</th>
                <th scope="col">{t('tokens.reused')}</th>
                <th scope="col">{t('tokens.output')}</th>
              </tr>
            </thead>
            <tbody>
              {groups.map(group => (
                <TokenLine key={group.group} name={t(TOKEN_GROUPS[group.group])} groups={[group]} />
              ))}
              {groups.length > 1 && <TokenLine name={t('tokens.all')} groups={groups} />}
            </tbody>
          </table>
          {unreported > 0 && <p className={cssClasses.warning}>{t('tokens.unreported', { count: unreported })}</p>}
          <p>{t('tokens.meaning')}</p>
          <p>{t('tokens.limits')}</p>
          <p>{t(hint)}</p>
        </div>
      )}
    </div>
  );
}

export namespace TokenTotals {
  export interface Props {
    scope: keyof typeof SCOPES;
    groups: readonly GroupUsage[];
    open: boolean;
    onToggle: () => void;
    className?: string | undefined;
  }
}
