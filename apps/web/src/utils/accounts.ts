import type { AccountView, Ms, ProviderId } from '@orc/contracts';
import type { StatusDot } from 'components/ui/StatusDot';

export const PROVIDER_NAMES: Record<ProviderId, string> = { claude: 'Claude Code', codex: 'Codex' };

/** Beside the name of an agent, where only the difference between them counts. */
export const SHORT_PROVIDER_NAMES: Record<ProviderId, string> = { claude: 'Claude', codex: 'Codex' };

export type AccountStatus = { tone: StatusDot.Tone; key: string; time?: Ms };

/** The one thing about an account that matters most right now. `key` is a translation key. */
export const accountStatus = (account: AccountView, now: Ms): AccountStatus => {
  if (account.status === 'expired') return { tone: 'danger', key: 'rail.status.expired' };
  if (account.status === 'signed_out') return { tone: 'off', key: 'rail.status.signed_out' };
  if (account.status === 'signing_in') return { tone: 'busy', key: 'rail.status.signing_in' };
  if (!account.enabled) return { tone: 'off', key: 'rail.status.paused' };
  if (account.limitedUntil !== null && account.limitedUntil > now) return { tone: 'danger', key: 'rail.status.limited', time: account.limitedUntil };
  if (account.sandbox === 'needs_setup') return { tone: 'warn', key: 'rail.status.needs_setup' };
  if (account.blocked.length > 0) return { tone: 'warn', key: 'rail.status.blocked' };
  return { tone: 'ok', key: 'rail.status.ready' };
};

/** Window names the providers use today. Another one is shown as it came. */
export const KNOWN_WINDOWS = ['5h', 'weekly', 'weekly-opus', 'weekly-sonnet'];

/**
 * Providers of which more than one subscription was added. A role takes only one of them, so
 * the owner has to know that the second never catches the first one's overflow.
 */
export const doubledSubscriptions = (accounts: readonly Pick<AccountView, 'provider' | 'auth'>[]): ProviderId[] => {
  const providers = accounts.filter(account => account.auth === 'subscription').map(account => account.provider);
  return [...new Set(providers.filter((provider, index) => providers.indexOf(provider) !== index))];
};
