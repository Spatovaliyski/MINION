import type { AccountView, AuthKind, Id, ProviderId, RouteInput, SandboxMode, SignInMethod } from '@orc/contracts';
import { HttpClient } from 'utils/http';

/** A check runs the provider's program, and the sandbox check a real command inside it. */
const CHECK_TIMEOUT_MS = 2 * 60_000;
/** The administrator prompt waits for a person at the PC. */
const SANDBOX_TIMEOUT_MS = 5 * 60_000;

/** The accounts of both providers. Every change also arrives through the event stream. */
export class AccountsService extends HttpClient {
  /** Creates the account and its login folder. It isn't signed in yet. */
  add(provider: ProviderId, auth: AuthKind, alias: string): Promise<AccountView> {
    return this.call('addAccount', { body: { provider, auth, alias } });
  }

  update(accountId: Id, change: AccountsService.Change): Promise<AccountView> {
    return this.call('updateAccount', { params: { id: accountId }, body: change });
  }

  async remove(accountId: Id): Promise<void> {
    await this.call('removeAccount', { params: { id: accountId } });
  }

  /** Checks login, sandbox and quota now. */
  async refresh(accountId: Id): Promise<void> {
    await this.call('refreshAccount', { params: { id: accountId } }, { timeoutMs: CHECK_TIMEOUT_MS });
  }

  /**
   * Resolves with the sign-in page when it still has to be opened by hand. The link is a
   * secret: show it, never store or log it.
   */
  async startSignIn(accountId: Id, method: SignInMethod): Promise<string | null> {
    return (await this.call('startSignIn', { params: { id: accountId }, body: { method } }, { timeoutMs: CHECK_TIMEOUT_MS })).url;
  }

  async cancelSignIn(accountId: Id): Promise<void> {
    await this.call('cancelSignIn', { params: { id: accountId } });
  }

  setApiKey(accountId: Id, apiKey: string): Promise<AccountView> {
    return this.call('setApiKey', { params: { id: accountId }, body: { apiKey } }, { timeoutMs: CHECK_TIMEOUT_MS });
  }

  setUpSandbox(accountId: Id, mode: SandboxMode): Promise<AccountView> {
    return this.call('setUpSandbox', { params: { id: accountId }, body: { mode } }, { timeoutMs: SANDBOX_TIMEOUT_MS });
  }
}

export namespace AccountsService {
  export type Change = RouteInput<'updateAccount'>['body'];
}
