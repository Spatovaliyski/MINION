import type { ProviderId } from '@orc/contracts';
import classnames from 'classnames';
import { Asterisk, Terminal, type LucideIcon } from 'lucide-react';
import cssClasses from './ProviderTile.scss';

// Neutral glyphs, not the providers' logos (spec 6.4). The glyph alone tells them apart.
const PROVIDERS: Record<ProviderId, LucideIcon> = { claude: Asterisk, codex: Terminal };

const ICON_SIZE = { sm: 12, md: 16 };

/** The mark of a provider beside an account. Where the provider's name isn't written, `label` says it. */
export function ProviderTile({ provider, size = 'md', label }: ProviderTile.Props) {
  const Icon = PROVIDERS[provider];
  return (
    <span className={classnames(cssClasses.tile, cssClasses[size])} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <Icon size={ICON_SIZE[size]} strokeWidth={1.75} />
    </span>
  );
}

export namespace ProviderTile {
  export interface Props {
    provider: ProviderId;
    /** `sm` fits in a line of text. */
    size?: 'sm' | 'md';
    /** For screen readers only. Without it they skip the tile. */
    label?: string;
  }
}
