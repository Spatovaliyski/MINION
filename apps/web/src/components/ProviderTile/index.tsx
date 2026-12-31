import type { ProviderId } from '@orc/contracts';
import classnames from 'classnames';
import type * as React from 'react';
import { ClaudeLogo, CodexLogo } from './logos';
import cssClasses from './ProviderTile.scss';

const LOGOS: Record<ProviderId, React.ComponentType> = { claude: ClaudeLogo, codex: CodexLogo };
/** Those with a ground of their own cover the tile. */
const FILLING: ReadonlySet<ProviderId> = new Set(['codex']);

/** The logo of a provider's agent beside its name or account. Where the name isn't written, `label` says it. */
export function ProviderTile({ provider, size = 'md', label }: ProviderTile.Props) {
  const Logo = LOGOS[provider];
  return (
    <span
      className={classnames(cssClasses.tile, cssClasses[size], FILLING.has(provider) && cssClasses.filled)}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <Logo />
    </span>
  );
}

export namespace ProviderTile {
  export interface Props {
    provider: ProviderId;
    /** `sm` fits in a line of text, `lg` beside two lines. */
    size?: 'sm' | 'md' | 'lg';
    /** For screen readers only. Without it they skip the tile. */
    label?: string;
  }
}
