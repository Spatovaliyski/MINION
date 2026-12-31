import { ROLE_GROUPS, ROLE_LIBRARY, type LibraryRole } from '@orc/contracts';
import { Badge } from 'components/ui/Badge';
import { Dialog } from 'components/ui/Dialog';
import { TextField } from 'components/ui/TextField';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from './RoleLibrary.scss';

const fits = ({ title, summary }: LibraryRole, search: string) => `${title} ${summary}`.toLowerCase().includes(search);

/** The menu of ready-made roles. A role that the team has already can't be chosen again. */
export function RoleLibrary({ taken, onPick, onClose }: RoleLibrary.Props) {
  const { t } = useTranslation();
  const baseId = React.useId();
  const [search, setSearch] = React.useState('');
  const found = ROLE_LIBRARY.filter(role => fits(role, search.trim().toLowerCase()));

  return (
    <Dialog open placement="right-wide" title={t('proposal.library.title')} onClose={onClose}>
      <TextField
        label={t('proposal.library.search')}
        type="search"
        autoComplete="off"
        data-autofocus
        value={search}
        onChange={event => setSearch(event.target.value)}
      />
      {found.length === 0 && <p className={cssClasses.none}>{t('proposal.library.none')}</p>}
      {ROLE_GROUPS.filter(group => found.some(role => role.group === group)).map(group => (
        <section key={group} className={cssClasses.group} aria-labelledby={`${baseId}-${group}`}>
          <h3 id={`${baseId}-${group}`}>{t(`proposal.library.group.${group}`)}</h3>
          <ul>
            {found
              .filter(role => role.group === group)
              .map(role => (
                <li key={role.name}>
                  <button type="button" className={cssClasses.role} disabled={taken.includes(role.name)} onClick={() => onPick(role)}>
                    <span className={cssClasses.title}>
                      {role.title}
                      <Badge>{t(`team.access.${role.access}`)}</Badge>
                    </span>
                    <span className={cssClasses.summary}>{role.summary}</span>
                    {role.isArt && <span className={cssClasses.summary}>{t('proposal.art')}</span>}
                    {taken.includes(role.name) && <span className={cssClasses.summary}>{t('proposal.library.there')}</span>}
                  </button>
                </li>
              ))}
          </ul>
        </section>
      ))}
    </Dialog>
  );
}

export namespace RoleLibrary {
  export interface Props {
    /** Names of the roles that are there already. */
    taken: readonly string[];
    onPick: (role: LibraryRole) => void;
    onClose: () => void;
  }
}
