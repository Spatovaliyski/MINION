import { DIRECT_ROLE, type Id, type MachineView, type ProjectView } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { useOverview } from 'hooks/useLive';
import { useMachineName, useMachines } from 'hooks/useMachines';
import { useMainComputer } from 'hooks/useMainComputer';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { linkedMachines } from 'utils/machines';
import { runningWork, type RunningWork } from 'utils/runningWork';
import shared from '../../../shared.scss';
import cssClasses from '../../MainComputer.scss';

/** Why it can't take a project now, or that it can. */
const READINESS: Partial<Record<MachineView['state'], string>> = { connected: 'ready', version_mismatch: 'version' };

/** What moves, what ends and what doesn't come along once a computer is chosen. */
function Consequences({ project, target }: { project: ProjectView; target: MachineView }) {
  const { t } = useTranslation();
  const overview = useOverview();
  const nameOf = useMachineName();
  const { name } = target;
  const work = overview ? runningWork(overview, project.id) : [];
  const there = work.filter(({ machineId }) => machineId !== undefined);
  const helpers = (project.helpers ?? []).filter(({ machineId }) => machineId !== target.id);
  const titleOf = ({ title, role, isLead }: RunningWork) => title ?? (isLead ? t('session.lead') : role === DIRECT_ROLE ? t('sidebar.direct') : role);

  return (
    <>
      <section className={cssClasses.part}>
        <h3 className={cssClasses.heading}>{t('mainComputer.choose.moves')}</h3>
        <p>{t('mainComputer.choose.moves_text')}</p>
        <p>{t('mainComputer.choose.stays')}</p>
      </section>
      <section className={cssClasses.part}>
        <h3 className={cssClasses.heading}>{t('mainComputer.choose.running')}</h3>
        {work.length === 0 ? (
          <p>{t('mainComputer.choose.running_none')}</p>
        ) : (
          <>
            <ul>
              {work
                .filter(({ machineId }) => machineId === undefined)
                .map(item => (
                  <li key={item.key}>{titleOf(item)}</li>
                ))}
            </ul>
            <p>{t('mainComputer.choose.running_text', { name })}</p>
          </>
        )}
        {there.length > 0 && (
          <>
            <p className={cssClasses.warning}>{t('mainComputer.choose.running_helpers')}</p>
            <ul>
              {there.map(item => (
                <li key={item.key}>{t('mainComputer.move.on', { title: titleOf(item), name: nameOf(item.machineId) })}</li>
              ))}
            </ul>
          </>
        )}
      </section>
      <section className={cssClasses.part}>
        <h3 className={cssClasses.heading}>{t('mainComputer.choose.helpers')}</h3>
        {helpers.length > 0 && (
          <>
            <p>{t('mainComputer.choose.helpers_forget')}</p>
            <p>{t('mainComputer.choose.helpers_text', { name })}</p>
            <ul>
              {helpers.map(({ machineId }) => (
                <li key={machineId}>{nameOf(machineId)}</li>
              ))}
            </ul>
          </>
        )}
        <p>{t('mainComputer.choose.helpers_self', { name })}</p>
      </section>
      <p className={cssClasses.part}>{t('mainComputer.choose.both', { name })}</p>
    </>
  );
}

/** Offers every linked computer as the new main one of the project, and says what that means before anything is asked of it. */
export function ChooseMain({ project, open, onClose }: ChooseMain.Props) {
  const { t } = useTranslation();
  const { machines } = useMachines();
  const { busy, propose } = useMainComputer();
  const [chosen, setChosen] = React.useState<Id | null>(null);
  const group = React.useId();
  const linked = linkedMachines(machines);
  // Gone again once it can't take it any more, such as after it went to sleep.
  const target = linked.find(({ id, state }) => id === chosen && state === 'connected') ?? null;

  return (
    <Dialog
      open={open}
      placement="large"
      title={t('mainComputer.choose.title')}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t('mainComputer.cancel')}</Button>
          <Button
            kind="primary"
            loading={busy}
            disabled={target === null}
            onClick={async () => {
              if (target && (await propose(project.id, target.id))) onClose();
            }}
          >
            {target ? t('mainComputer.choose.submit', { name: target.name }) : t('mainComputer.choose.pick')}
          </Button>
        </>
      }
    >
      <div className={cssClasses.content}>
        <p>{t('mainComputer.choose.intro')}</p>
        <fieldset className={cssClasses.part}>
          <legend className={cssClasses.heading}>{t('mainComputer.choose.which')}</legend>
          <div className={cssClasses.machines}>
            {linked.map(({ id, name, state }) => (
              <label key={id} className={shared.choice}>
                <input type="radio" name={group} disabled={state !== 'connected' || busy} checked={target?.id === id} onChange={() => setChosen(id)} />
                <span>
                  {name}
                  <small>{t(`mainComputer.choose.${READINESS[state] ?? 'offline'}`)}</small>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {target && <Consequences project={project} target={target} />}
      </div>
    </Dialog>
  );
}

export namespace ChooseMain {
  export interface Props {
    project: ProjectView;
    open: boolean;
    onClose: () => void;
  }
}
