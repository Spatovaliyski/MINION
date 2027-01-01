import type { ProjectView } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { useMainComputer } from 'hooks/useMainComputer';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { MainDecision } from '../..';
import cssClasses from '../shared.scss';

const SIDES = ['here', 'there'] as const;

/** Which of two computers that both claim the project goes on. Nothing is chosen at first, because either choice leaves work behind. */
export function ChooseSide({ project, open, name, onClose }: MainDecision.DialogProps & { project: ProjectView }) {
  const { t } = useTranslation();
  const { busy, choose } = useMainComputer();
  const [side, setSide] = React.useState<(typeof SIDES)[number] | null>(null);
  const group = React.useId();

  return (
    <Dialog
      open={open}
      title={t('mainComputer.conflict.dialog', { project: project.name })}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t('mainComputer.cancel')}</Button>
          <Button
            kind="primary"
            loading={busy}
            disabled={side === null}
            onClick={async () => {
              if (side !== null && (await choose(project.id, side))) onClose();
            }}
          >
            {t('mainComputer.conflict.submit')}
          </Button>
        </>
      }
    >
      <fieldset className={cssClasses.part}>
        <legend className={cssClasses.hint}>{t('mainComputer.conflict.pick')}</legend>
        <div className={cssClasses.choices}>
          {SIDES.map(value => (
            <label key={value} className={cssClasses.choice}>
              <input type="radio" name={group} checked={side === value} onChange={() => setSide(value)} />
              <span>
                {t(`mainComputer.conflict.${value}`, { name })}
                <small>{t(`mainComputer.conflict.${value}_hint`, { name })}</small>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
    </Dialog>
  );
}
