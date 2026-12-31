import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { OrcError, type Identity, type Ms, type ProviderAccount } from '@orc/contracts';
import { fromIso } from './quota.ts';

const KEY_FILE = 'api-key';
/** What `auth status` calls the two ways of signing in that this app offers. */
export const EXPECTED_METHOD = { subscription: 'claude.ai', api_key: 'api_key' } as const;

// Key ------------------------------------------------------------------------

export const readKey = async (account: ProviderAccount): Promise<string | null> => {
  try {
    return (await readFile(join(account.homeDir, KEY_FILE), 'utf8')).trim() || null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new OrcError('unavailable', 'The API key of this account could not be read.');
  }
};

export const saveKey = async (account: ProviderAccount, apiKey: string): Promise<void> => {
  const key = apiKey.trim();
  // `sk-ant-oat` belongs to a subscription. Using one here would get round the rules for plan logins.
  if (!/^sk-ant-(?!oat)[\w-]{8,}$/.test(key)) throw new OrcError('invalid', 'This is not an Anthropic API key. It starts with sk-ant-.');
  await writeFile(join(account.homeDir, KEY_FILE), key, { mode: 0o600 });
};

export const deleteKey = (account: ProviderAccount): Promise<void> => rm(join(account.homeDir, KEY_FILE), { force: true });

export const keyIdentity = (key: string): Identity => ({ label: `API key …${key.slice(-4)}`, plan: null, expiresAt: null });

// Status ---------------------------------------------------------------------

export interface AuthStatus {
  loggedIn: boolean;
  method: string;
  provider: string;
  email: string | null;
  organization: string | null;
  plan: string | null;
  expiresAt: Ms | null;
}

/** Null when the output isn't a status. It is printed with exit code 1 when signed out. */
export const parseAuthStatus = (stdout: string): AuthStatus | null => {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(stdout.slice(stdout.indexOf('{'), stdout.lastIndexOf('}') + 1));
  } catch {
    return null;
  }
  if (typeof raw.loggedIn !== 'boolean') return null;
  const text = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value : null);
  return {
    loggedIn: raw.loggedIn,
    method: text(raw.authMethod) ?? 'unknown',
    provider: text(raw.apiProvider) ?? 'unknown',
    email: text(raw.email),
    organization: text(raw.orgName),
    plan: text(raw.subscriptionType),
    expiresAt: typeof raw.loginExpiresAt === 'number' ? Math.max(0, Math.round(raw.loginExpiresAt)) : fromIso(raw.loginExpiresAt),
  };
};

/** `loggedIn` alone is also true for a stray token or another cloud, valid or not. */
export const isExpectedLogin = (status: AuthStatus, account: ProviderAccount): boolean =>
  status.loggedIn && status.provider === 'firstParty' && status.method === EXPECTED_METHOD[account.auth];

/** Personal accounts have an organization named after the email, which would only repeat it. */
export const labelOf = (email: string, organization: string | null): string =>
  organization && !organization.toLowerCase().includes(email.toLowerCase()) ? `${email} (${organization})` : email;
