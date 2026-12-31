import { OrcError, type AccountView, type SignInMethod } from '@orc/contracts';
import { useErrorToast } from 'hooks/useErrorToast';
import { useSignInNews } from 'hooks/useLive';
import * as React from 'react';
import { AccountsService } from 'services/Accounts';

export type SignInPhase = 'idle' | 'waiting' | 'done' | 'failed' | 'cancelled' | 'duplicate';

interface Attempt {
  method: SignInMethod;
  /** News up to this belongs to an earlier attempt. */
  after: number;
  wasReady: boolean;
}

/**
 * One account's sign-in as this page sees it. The result comes through the event stream, so
 * `start` only begins it. `url` is set when the page has to be opened by hand. `otherRunning`:
 * the provider allows one sign-in at a time and another one is under way.
 */
export const useSignIn = (account: AccountView) => {
  const { toastError } = useErrorToast();
  const [service] = React.useState(() => new AccountsService());
  const news = useSignInNews(account.id);
  const [attempt, setAttempt] = React.useState<Attempt | null>(null);
  const [url, setUrl] = React.useState<string | null>(null);
  const [otherRunning, setOtherRunning] = React.useState(false);

  // The end of a given up attempt can arrive after the next one began.
  const fresh = attempt !== null && news !== null && news.startedSeq > attempt.after ? news : null;

  const phase = ((): SignInPhase => {
    if (fresh && fresh.phase !== 'started') return fresh.phase === 'finished' ? 'done' : fresh.phase;
    // Also without the news, for example after the stream had to start over.
    if (attempt && !attempt.wasReady && account.status === 'ready') return 'done';
    // `signing_in` without an attempt: it was started before this page was loaded.
    return attempt || account.status === 'signing_in' ? 'waiting' : 'idle';
  })();

  const start = async (method: SignInMethod) => {
    setUrl(null);
    setOtherRunning(false);
    setAttempt({ method, after: news?.seq ?? 0, wasReady: account.status === 'ready' });
    try {
      setUrl(await service.startSignIn(account.id, method));
    } catch (error) {
      setAttempt(null);
      if (error instanceof OrcError && error.code === 'conflict') setOtherRunning(true);
      else toastError(error);
    }
  };

  /** Forgets the outcome, so the next look starts clean. */
  const reset = () => {
    setAttempt(null);
    setUrl(null);
    setOtherRunning(false);
  };

  /** Also resolves when there was nothing left to cancel. */
  const cancel = async () => {
    try {
      await service.cancelSignIn(account.id);
      reset();
    } catch (error) {
      toastError(error);
    }
  };

  return {
    phase,
    method: attempt?.method ?? null,
    url: phase === 'waiting' ? url : null,
    duplicateOf: fresh?.duplicateOf ?? null,
    otherRunning,
    start,
    cancel,
    reset,
  };
};
