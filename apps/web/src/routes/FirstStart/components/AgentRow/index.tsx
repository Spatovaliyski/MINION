import type { ProviderId } from '@orc/contracts';
import { ProviderTile } from 'components/ProviderTile';
import type * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from './AgentRow.scss';

/** One agent with what it is doing now, and below it what that needs. */
export function AgentRow({ provider, hint, end, children }: AgentRow.Props) {
  const { t } = useTranslation();
  return (
    <li className={cssClasses.row}>
      <div className={cssClasses.line}>
        <ProviderTile provider={provider} size="lg" />
        <div className={cssClasses.words}>
          <p className={cssClasses.name}>{t(`setup.program.${provider}`)}</p>
          <p className={cssClasses.hint}>{hint}</p>
        </div>
        <div className={cssClasses.end}>{end}</div>
      </div>
      {children && <div className={cssClasses.below}>{children}</div>}
    </li>
  );
}

export namespace AgentRow {
  export interface Props {
    provider: ProviderId;
    hint: React.ReactNode;
    end?: React.ReactNode;
    children?: React.ReactNode;
  }
}
