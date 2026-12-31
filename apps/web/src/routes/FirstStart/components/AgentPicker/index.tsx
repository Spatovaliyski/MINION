import type { ProviderId, SetupView } from '@orc/contracts';
import { ProviderTile } from 'components/ProviderTile';
import { ArrowUpRight, Search } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from './AgentPicker.scss';

/** All agents MINION can work with, to choose from. None is needed. */
export function AgentPicker({ agents, programs, picked, disabled, onToggle }: AgentPicker.Props) {
  const { t } = useTranslation();
  const [query, setQuery] = React.useState('');
  const wanted = query.trim().toLowerCase();
  const shown = agents.filter(id => `${t(`setup.program.${id}`)} ${t(`firstStart.maker.${id}`)}`.toLowerCase().includes(wanted));

  const found = (id: ProviderId) => {
    const program = programs.find(({ name }) => name === id);
    if (!program) return null;
    if (program.status === 'ok') return t('firstStart.found');
    if (program.offer) return null;
    // MINION has no copy for this kind of computer.
    return (
      <a href={program.installUrl} target="_blank" rel="noopener noreferrer">
        {t('agents.instructions')}
        <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden />
      </a>
    );
  };

  return (
    <div>
      <div className={cssClasses.search}>
        <Search size={16} strokeWidth={1.75} aria-hidden />
        <input type="search" aria-label={t('firstStart.search')} placeholder={t('firstStart.search')} value={query} onChange={event => setQuery(event.target.value)} />
      </div>
      <ul className={cssClasses.list} aria-label={t('firstStart.agents')}>
        {shown.map(id => {
          const program = programs.find(({ name }) => name === id);
          const isImpossible = program !== undefined && program.status !== 'ok' && program.offer === null;
          return (
            <li key={id} className={cssClasses.agent}>
              <label className={cssClasses.choice}>
                <ProviderTile provider={id} />
                <span className={cssClasses.words}>
                  <span className={cssClasses.name}>{t(`setup.program.${id}`)}</span>
                  <span className={cssClasses.maker}>{t(`firstStart.maker.${id}`)}</span>
                </span>
                <input type="checkbox" aria-label={t(`setup.program.${id}`)} checked={picked.has(id)} disabled={disabled || isImpossible} onChange={() => onToggle(id)} />
              </label>
              <span className={cssClasses.found}>{found(id)}</span>
            </li>
          );
        })}
        {shown.length === 0 && <li className={cssClasses.none}>{t('firstStart.no_match')}</li>}
      </ul>
    </div>
  );
}

export namespace AgentPicker {
  export interface Props {
    agents: readonly ProviderId[];
    /** Empty until the computer was looked at. */
    programs: SetupView['programs'];
    picked: ReadonlySet<ProviderId>;
    disabled: boolean;
    onToggle: (id: ProviderId) => void;
  }
}
