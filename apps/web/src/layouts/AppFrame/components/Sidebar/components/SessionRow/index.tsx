import type { SessionView } from '@orc/contracts';
import classnames from 'classnames';
import { Menu } from 'components/ui/Menu';
import { useSessionControls } from 'hooks/useSessionControls';
import { Archive, ArchiveRestore } from 'lucide-react';
import type * as React from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router';
import { paths } from 'utils/paths';
import cssClasses from '../../Sidebar.scss';

const ICON = { size: 14, strokeWidth: 1.75, 'aria-hidden': true } as const;

/** One session in the side bar, with what can be done with it. */
export function SessionRow({ session, title, note, hint, icon, end, onArchived }: SessionRow.Props) {
  const { t } = useTranslation();
  const { busy, setArchived } = useSessionControls();
  const isArchived = session.archivedAt !== null;
  return (
    <li className={cssClasses.row}>
      <NavLink to={paths.conversation(session)} className={({ isActive }) => classnames(cssClasses.link, note !== undefined && cssClasses.past, isActive && cssClasses.active)}>
        {icon}
        <span className={cssClasses.title} title={hint ?? title}>
          {title}
          {/* The space is for a screen reader, which reads both lines as one. */}
          {note !== undefined && <span className={cssClasses.about}> {note}</span>}
        </span>
        {end}
      </NavLink>
      <div className={cssClasses.menu}>
        <Menu
          label={t('sidebar.session_actions', { title })}
          buttonClassName={cssClasses['menu-button']}
          items={[
            {
              id: 'archive',
              label: t(isArchived ? 'sidebar.restore' : 'sidebar.archive'),
              icon: isArchived ? <ArchiveRestore {...ICON} /> : <Archive {...ICON} />,
              disabled: busy,
              onSelect: async () => {
                if (await setArchived(session.id, !isArchived)) onArchived?.();
              },
            },
          ]}
        />
      </div>
    </li>
  );
}

export namespace SessionRow {
  export interface Props {
    session: SessionView;
    title: string;
    /** A second line, for what the title doesn't say. */
    note?: string;
    /** More than fits the row, shown on hover. Default: the title. */
    hint?: string;
    /** Before the title. */
    icon: React.ReactNode;
    /** After it: a state or a word. */
    end?: React.ReactNode;
    /** After it was archived or restored. */
    onArchived?: () => void;
  }
}
