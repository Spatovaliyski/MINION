import classnames from 'classnames';
import { AppMenu } from 'components/AppMenu';
import { BrandMark } from 'components/BrandMark';
import { ConnectionNotice } from 'components/ConnectionNotice';
import { DemoMark } from 'components/DemoMark';
import { Check } from 'lucide-react';
import type * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from './SetupFrame.scss';

/** The frame of the first start: no side bar, the steps at the left, one question in the middle. */
export function SetupFrame({ steps, current, children }: SetupFrame.Props) {
  const { t } = useTranslation();
  const at = steps.indexOf(current);

  return (
    <div className={cssClasses.shell}>
      <aside className={cssClasses.side}>
        <div className={cssClasses.brand}>
          <AppMenu>
            <BrandMark />
            <span>{t('common.app_name')}</span>
          </AppMenu>
          <DemoMark />
        </div>
        <ol className={cssClasses.steps} aria-label={t('setup.steps.label')}>
          {steps.map((step, index) => (
            <li
              key={step}
              className={classnames(cssClasses.step, index === at && cssClasses.current, index < at && cssClasses.done)}
              aria-current={index === at ? 'step' : undefined}
            >
              <span className={cssClasses.number} aria-hidden>
                {index < at ? <Check size={14} strokeWidth={2} /> : index + 1}
              </span>
              <span className={cssClasses.words}>
                <span className={cssClasses.name}>
                  {t(`setup.steps.${step}.name`)}
                  {index < at && <span className={cssClasses.hidden}>{t('setup.steps.done')}</span>}
                </span>
                <span className={cssClasses.hint}>{t(`setup.steps.${step}.hint`)}</span>
              </span>
            </li>
          ))}
        </ol>
        <p className={cssClasses.changeable}>{t('setup.changeable')}</p>
      </aside>
      <main className={cssClasses.panel}>
        <ConnectionNotice />
        <div className={cssClasses.scroll}>{children}</div>
      </main>
    </div>
  );
}

export namespace SetupFrame {
  export type StepName = 'computer' | 'account' | 'project' | 'team';
  export interface Props {
    steps: readonly StepName[];
    current: StepName;
    children?: React.ReactNode;
  }
}
