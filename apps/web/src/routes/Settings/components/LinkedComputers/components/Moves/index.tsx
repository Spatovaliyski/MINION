import { Group } from 'components/Group';
import { MainDecision } from 'components/MainDecision';
import { MoveSteps } from 'components/MoveSteps';
import { Row } from 'components/Row';
import { Button } from 'components/ui/Button';
import { useOverview } from 'hooks/useLive';
import { useMachineName, useMachines } from 'hooks/useMachines';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { isGivenUp, isGoingOn, mainNeeds } from 'utils/mainNeed';
import { paths } from 'utils/paths';
import cssClasses from './Moves.scss';

/**
 * The projects that move between this computer and others. One that comes in has no page of its own here before it has
 * arrived, so this is where its way is shown, and why it didn't come. What goes out is shown while it goes on.
 */
export function Moves() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { machines, handovers } = useMachines();
  const projects = useOverview()?.projects ?? [];
  const nameOf = useMachineName();
  const needs = mainNeeds([], handovers);
  // Given to a computer that is no longer linked, so it can't finish any more.
  const lost = handovers.filter(handover => isGivenUp(handover) && machines.some(({ id, state }) => id === handover.machineId && state === 'unlinked'));
  const going = handovers.filter(handover => isGoingOn(handover) && !lost.includes(handover) && !(handover.direction === 'in' && handover.state === 'proposed'));
  // Of a project that is here, its own settings say it.
  const broken = handovers.filter(({ state, direction, projectId }) => state === 'cancelled' && direction === 'in' && !projects.some(({ id }) => id === projectId));
  if (needs.length + going.length + lost.length + broken.length === 0) return null;

  return (
    <Group title={t('mainComputer.moves')}>
      {needs.map(need => (
        <div key={need.key} className={cssClasses.decision}>
          <MainDecision need={need} />
        </div>
      ))}
      {going.map(handover => (
        <div key={handover.id} className={cssClasses.move}>
          <p className={cssClasses.title}>
            {handover.projectName}: {t(`mainComputer.move.${handover.direction === 'out' ? 'to' : 'from'}`, { name: nameOf(handover.machineId) })}
          </p>
          <MoveSteps handover={handover} />
        </div>
      ))}
      {lost.map(({ id, projectId, projectName, machineId }) => (
        <Row key={id} label={projectName} hint={t('mainComputer.given.lost', { name: nameOf(machineId) })}>
          <Button size="sm" onClick={() => void navigate({ pathname: paths.projectSettings(projectId), hash: '#main' })}>
            {t('mainComputer.given.open')}
          </Button>
        </Row>
      ))}
      {broken.map(({ id, projectName, machineId, problem }) => {
        const name = nameOf(machineId);
        return (
          <Row
            key={id}
            label={`${projectName}: ${t('mainComputer.broke.title_in', { name })}`}
            hint={`${t(`mainComputer.broke.problem.${problem ?? 'failed'}`)} ${t('mainComputer.broke.stays_in', { name })}`}
          />
        );
      })}
    </Group>
  );
}
