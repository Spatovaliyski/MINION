import { CONFIG_FILE, type MergePolicy, type ProjectView } from '@orc/contracts';
import { Group } from 'components/Group';
import { ReviewSwitch } from 'components/ReviewSwitch';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from '../shared.scss';

const POLICIES: readonly MergePolicy[] = ['manual', 'lead', 'auto'];

/**
 * Who may merge. The choice is saved with the page's save bar, because arrow keys change a radio
 * as they move. The Manager's review counts at once.
 */
export function Merging({ titleId, project, policy, isLocal, busy, onPolicy, onReview }: Merging.Props) {
  const { t } = useTranslation();
  const name = React.useId();
  const hasGates = project.config.gates.length > 0;

  return (
    <Group titleId={titleId} title={t('projectSettings.merge.title')} description={t('projectSettings.merge.protected')}>
      {project.config.error !== null ? (
        <p className={cssClasses.warning}>{t('projectSettings.merge.broken', { file: CONFIG_FILE })}</p>
      ) : (
        !hasGates && <p className={cssClasses.warning}>{t('projectSettings.merge.no_gates')}</p>
      )}
      <ReviewSwitch
        project={project}
        checked={project.leadReviews}
        disabled={busy}
        row={{ note: t('projectSettings.merge.at_once') }}
        onChange={leadReviews => void onReview(leadReviews)}
      />
      <fieldset className={cssClasses.choices}>
        <legend className={cssClasses.legend}>{t('projectSettings.merge.title')}</legend>
        {POLICIES.map(value => (
          <label key={value} className={cssClasses.choice}>
            <input
              type="radio"
              name={name}
              value={value}
              checked={policy === value}
              // Another device may only take rights away.
              disabled={value !== 'manual' && isLocal !== true}
              onChange={() => onPolicy(value)}
            />
            <span>
              <span className={cssClasses.name}>{t(`projectSettings.merge.${value}`)}</span>
              <small>{t(`projectSettings.merge.${value}_hint`)}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {hasGates && !project.leadReviews && policy !== 'manual' && <p className={cssClasses.warning}>{t('projectSettings.merge.yours')}</p>}
      {isLocal === false && <p className={cssClasses.text}>{t('projectSettings.merge.only_pc')}</p>}
    </Group>
  );
}

export namespace Merging {
  export interface Props {
    titleId: string;
    project: ProjectView;
    /** The chosen one, saved or not. */
    policy: MergePolicy;
    isLocal: boolean | null;
    busy: boolean;
    onPolicy: (policy: MergePolicy) => void;
    /** Whether the Manager looks at results before the owner does. */
    onReview: (leadReviews: boolean) => Promise<boolean>;
  }
}
