import { APP_NAME, type MachineView, type ProjectView } from '@orc/contracts';
import { Group } from 'components/Group';
import { MainDecision } from 'components/MainDecision';
import { MoveSteps } from 'components/MoveSteps';
import { Row } from 'components/Row';
import { Button } from 'components/ui/Button';
import { useMachineName, useMachines } from 'hooks/useMachines';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { linkedMachines } from 'utils/machines';
import { isGivenUp, isGoingOn, isWaitingHere, mainNeeds } from 'utils/mainNeed';
import { paths } from 'utils/paths';
import cssClasses from '../shared.scss';
import { ChooseMain } from './components/ChooseMain';
import own from './MainComputer.scss';
import { RecoverMain } from './components/RecoverMain';

/** What to do first while it has not taken a project that was given to it. */
const GIVEN: Partial<Record<MachineView['state'], string>> = { connected: 'wait', version_mismatch: 'update' };

/** Which computer decides about the project, how to choose another one, how far a move is, and the way back when the other one is gone. */
export function MainComputer({ titleId, project, isLocal }: MainComputer.Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { machines, handovers } = useMachines();
  const nameOf = useMachineName();
  const [asked, setAsked] = React.useState<'choose' | 'recover' | null>(null);

  const state = project.main?.state ?? 'here';
  const otherId = project.main?.machineId ?? null;
  const other = machines.find(({ id }) => id === otherId);
  const name = nameOf(otherId);
  const mine = handovers.filter(({ projectId }) => projectId === project.id);
  const isUnlinked = other?.state === 'unlinked';
  // Without a link it can't finish any more, whatever the list says.
  const isGiven = state === 'elsewhere' && mine.some(isGivenUp);
  const going = mine.find(handover => isGoingOn(handover) && !(isUnlinked && isGivenUp(handover)));
  const need = mainNeeds([project], mine)[0];
  // The list has only the latest one of a project, so this is how the last try ended.
  const broken = going ? undefined : mine.find(handover => handover.state === 'cancelled' && handover.direction === 'out');
  const isHere = state === 'here' || state === 'moving';
  const canChoose = linkedMachines(machines).length > 0;
  const close = () => setAsked(null);

  return (
    <Group titleId={titleId} title={t('mainComputer.title')} description={t('mainComputer.intro')}>
      {need && (
        <div className={own.decision}>
          <MainDecision need={need} />
        </div>
      )}
      {going && !need && <MoveSteps handover={going} />}
      {isHere && !going && (
        <Row label={t('mainComputer.here.label')} hint={`${t('mainComputer.here.hint')}${canChoose ? '' : ` ${t('mainComputer.here.none')}`}`}>
          {isLocal && canChoose && (
            <Button size="sm" onClick={() => setAsked('choose')}>
              {t(broken ? 'mainComputer.broke.again' : 'mainComputer.here.choose')}
            </Button>
          )}
        </Row>
      )}
      {isHere && broken && (
        <div className={cssClasses.warning} role="status">
          <p>{t('mainComputer.broke.title', { name: nameOf(broken.machineId) })}</p>
          <p>
            {t(`mainComputer.broke.problem.${broken.problem ?? 'failed'}`)} {t('mainComputer.broke.stays')}
          </p>
        </div>
      )}
      {isGiven && other && !isUnlinked && (
        <p className={cssClasses.text}>{t(`mainComputer.given.${GIVEN[other.state] ?? 'turn_on'}`, { name })}</p>
      )}
      {/* With a newer copy waiting here, taking back the old one would be the wrong way. */}
      {state === 'elsewhere' && !(going && isWaitingHere(going)) && (
        <>
          {!isGiven && <Row label={name} hint={`${t('mainComputer.elsewhere.hint')} ${t('mainComputer.elsewhere.take_back', { name })}`} />}
          {/* Known to be unlinked: one that was not read yet must not open the way back. */}
          {isUnlinked ? (
            <Row label={t('mainComputer.elsewhere.lost', { name })} hint={t(isGiven ? 'mainComputer.given.lost' : 'mainComputer.elsewhere.recover_hint', { name })}>
              {isLocal && (
                <Button size="sm" kind="danger" onClick={() => setAsked('recover')}>
                  {t('mainComputer.elsewhere.recover')}
                </Button>
              )}
            </Row>
          ) : (
            <>
              {!isGiven && (
                <p className={cssClasses.note}>
                  {t('mainComputer.elsewhere.helpers', { name })}{' '}
                  {/* The row below has a button that leads there. */}
                  {(!other || other.state === 'connected') && <Link to={paths.linkedSettings}>{t('mainComputer.elsewhere.lost_open')}</Link>}
                </p>
              )}
              {other && other.state !== 'connected' && (
                <Row label={t('mainComputer.elsewhere.lost', { name })} hint={t('mainComputer.elsewhere.lost_hint')}>
                  <Button size="sm" onClick={() => void navigate(paths.linkedSettings)}>
                    {t('mainComputer.elsewhere.lost_open')}
                  </Button>
                </Row>
              )}
            </>
          )}
        </>
      )}
      {isLocal === false && !need && <p className={cssClasses.text}>{t('mainComputer.only_pc', { app: APP_NAME })}</p>}
      <ChooseMain project={project} open={asked === 'choose'} onClose={close} />
      <RecoverMain project={project} name={name} open={asked === 'recover'} onClose={close} />
    </Group>
  );
}

export namespace MainComputer {
  export interface Props {
    titleId: string;
    project: ProjectView;
    isLocal: boolean | null;
  }
}
