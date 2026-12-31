import type { ProjectView, PushPolicy } from '@orc/contracts';
import { Group } from 'components/Group';
import { usePush } from 'hooks/usePush';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from '../shared.scss';

const POLICIES: readonly PushPolicy[] = ['ask', 'auto'];

/** Whether merged work goes online by itself. Saved with the page's save bar, as the merge policy. */
export function Pushing({ titleId, project, policy, isLocal, onPolicy }: Pushing.Props) {
  const { t } = useTranslation();
  const name = React.useId();
  const { push } = usePush(project.id);
  const { baseBranch } = project;

  return (
    <Group titleId={titleId} title={t('projectSettings.push.title')} description={t('projectSettings.push.intro', { branch: baseBranch })}>
      {push?.problem && <p className={cssClasses.warning}>{t(`push.problem.${push.problem}`, { branch: baseBranch })}</p>}
      <fieldset className={cssClasses.choices}>
        <legend className={cssClasses.legend}>{t('projectSettings.push.title')}</legend>
        {POLICIES.map(value => (
          <label key={value} className={cssClasses.choice}>
            <input
              type="radio"
              name={name}
              value={value}
              checked={policy === value}
              // Another device may only take rights away.
              disabled={value === 'auto' && isLocal !== true}
              onChange={() => onPolicy(value)}
            />
            <span>
              <span className={cssClasses.name}>{t(`projectSettings.push.${value}`)}</span>
              <small>{t(`projectSettings.push.${value}_hint`)}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {push?.remote && <p className={cssClasses.text}>{t('projectSettings.push.target', { address: push.remote.address })}</p>}
      {isLocal === false && <p className={cssClasses.text}>{t('projectSettings.push.only_pc')}</p>}
    </Group>
  );
}

export namespace Pushing {
  export interface Props {
    titleId: string;
    project: ProjectView;
    /** The chosen one, saved or not. */
    policy: PushPolicy;
    isLocal: boolean | null;
    onPolicy: (policy: PushPolicy) => void;
  }
}
