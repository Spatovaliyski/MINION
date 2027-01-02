import classnames from 'classnames';
import { Spinner } from 'components/ui/Spinner';
import { useMachines } from 'hooks/useMachines';
import { MonitorCog } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router';
import { runsForOthers, worksForOthers } from 'utils/lentWork';
import { paths } from 'utils/paths';
import cssClasses from './LentWorkLink.scss';

/** The way to what this computer does for others, with a ring while it does something. Nothing on a computer that lends nothing. */
export function LentWorkLink({ isSmall = false }: LentWorkLink.Props) {
  const { t } = useTranslation();
  const { machines } = useMachines();
  if (!worksForOthers(machines)) return null;
  const count = runsForOthers(machines);
  const running = count > 0 ? t('lentWork.nav_running', { count }) : null;
  const name = [t('lentWork.nav'), running].filter(Boolean).join(', ');

  return (
    <NavLink to={paths.work} className={({ isActive }) => classnames(cssClasses.link, isSmall && cssClasses.small, isActive && cssClasses.active)} aria-label={name} title={isSmall ? name : undefined}>
      <MonitorCog size={isSmall ? 16 : 14} strokeWidth={1.75} aria-hidden />
      {!isSmall && <span className={cssClasses.name}>{t('lentWork.nav')}</span>}
      {running !== null && (
        <span className={cssClasses.mark} title={isSmall ? undefined : running}>
          <Spinner size="sm" />
        </span>
      )}
    </NavLink>
  );
}

export namespace LentWorkLink {
  export interface Props {
    /** The side bar shows icons only. */
    isSmall?: boolean;
  }
}
