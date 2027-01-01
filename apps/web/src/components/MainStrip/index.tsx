import type { HandoverView, ProjectView } from '@orc/contracts';
import { useMachineName, useMachines } from 'hooks/useMachines';
import { ArrowRightLeft, BookOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, type LinkProps } from 'react-router';
import { isGoingOn, isMoving, waitReason } from 'utils/mainNeed';
import { paths } from 'utils/paths';
import cssClasses from './MainStrip.scss';

interface Line {
  key: string;
  text: string;
  to: LinkProps['to'];
  isMoving: boolean;
}

/**
 * Said across every page of a project that another computer decides about or that is on its way there, and on
 * all pages while one is on its way here. What needs a decision stands under "Needs you".
 */
export function MainStrip({ project }: MainStrip.Props) {
  const { t } = useTranslation();
  const { machines, handovers } = useMachines();
  const nameOf = useMachineName();

  const ofProject = ({ id, main }: ProjectView): Line[] => {
    const to = { pathname: paths.projectSettings(id), hash: '#main' };
    const out = handovers.find(({ projectId, direction, ...rest }) => projectId === id && direction === 'out' && isGoingOn(rest));
    if (main?.state === 'elsewhere') {
      const isUnlinked = machines.some(({ id, state }) => id === main.machineId && state === 'unlinked');
      const key = out?.state !== 'released' ? 'elsewhere' : isUnlinked ? 'given_lost' : 'elsewhere_waits';
      return [{ key: id, text: t(`mainComputer.strip.${key}`, { name: nameOf(main.machineId) }), to, isMoving: key === 'elsewhere_waits' }];
    }
    if (!out) return [];
    return [{ key: id, text: t(`mainComputer.strip.${out.state === 'proposed' ? 'proposed' : 'moving'}`, { name: nameOf(out.machineId) }), to, isMoving: true }];
  };
  const coming = (handover: HandoverView): Line => ({
    key: handover.id,
    text: t(`mainComputer.strip.${waitReason(handover, machines.find(({ id }) => id === handover.machineId)) ? 'waits' : 'coming'}`, { project: handover.projectName, name: nameOf(handover.machineId) }),
    to: paths.linkedSettings,
    isMoving: true,
  });

  const lines = [...(project ? ofProject(project) : []), ...handovers.filter(handover => handover.direction === 'in' && isMoving(handover)).map(coming)];
  return lines.map(line => (
    <div key={line.key} className={cssClasses.strip} role="status">
      {line.isMoving ? <ArrowRightLeft size={16} strokeWidth={1.75} aria-hidden /> : <BookOpen size={16} strokeWidth={1.75} aria-hidden />}
      <span className={cssClasses.text}>{line.text}</span>
      <Link to={line.to} className={cssClasses.link}>
        {t('mainComputer.strip.show')}
      </Link>
    </div>
  ));
}

export namespace MainStrip {
  export interface Props {
    /** Of the page, if it belongs to one. */
    project: ProjectView | undefined;
  }
}
