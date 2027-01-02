import classnames from 'classnames';
import { CopyButton } from 'components/CopyButton';
import { useTranslation } from 'react-i18next';
import cssClasses from './Facts.scss';

/** What is known about an agent or its work, one fact to a line, each with its name. Nothing when nothing is known. */
export function Facts({ facts, label }: Facts.Props) {
  const { t } = useTranslation();
  if (facts.length === 0) return null;
  return (
    <dl className={cssClasses.facts} aria-label={label}>
      {facts.map(({ name, value, full = value, copy, isWarning = false }) => (
        <div key={name} className={cssClasses.fact}>
          <dt className={cssClasses.name}>{name}</dt>
          <dd className={classnames(cssClasses.value, isWarning && cssClasses.warning)} title={full}>
            {value}
          </dd>
          {copy !== undefined && (
            <dd className={cssClasses.copy}>
              <CopyButton text={copy} label={t('facts.copy', { name })} />
            </dd>
          )}
        </div>
      ))}
    </dl>
  );
}

export namespace Facts {
  export interface Fact {
    name: string;
    /** In one line. What doesn't fit is cut off at its end. */
    value: string;
    /** All of it, for the pointer, where `value` is a short form. */
    full?: string;
    /** Given for what somebody would paste elsewhere. */
    copy?: string;
    isWarning?: boolean;
  }
  export interface Props {
    facts: readonly Fact[];
    label: string;
  }
}
