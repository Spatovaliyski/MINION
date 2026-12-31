import { uptime } from 'node:os';
import { APP_NAME, OrcError, type Id, type Reader } from '@orc/contracts';
import type { Core } from './core.ts';
import { emitAccount, emitIn, need } from './emit.ts';
import { describeError } from './log.ts';
import type { Approvals } from './turns/approvals.ts';

/** Then no program of the last run can be left. Each one was started after an event about it. */
const restartedSince = (read: Reader): boolean => {
  const last = read.events(read.latestSeq() - 1, 1)[0];
  return last !== undefined && Date.now() - uptime() * 1000 > last.at;
};

/**
 * Puts the database right after the last run ended without doing so itself. Runs before anything
 * is dispatched or served. Leftover programs go first: they could still be changing files.
 */
export const recover = async (core: Core, approvals: Approvals): Promise<void> => {
  const { store, platform, clock, log } = core;

  const left = store.read.processes();
  let processesKilled = 0;
  if (left.length > 0) {
    let killed: number[] = [];
    try {
      ({ killed } = await platform.reap(left.map(process => process.ref)));
    } catch (error) {
      // Starting agents beside unknown ones in the same folders would be worse than not starting.
      log('error', 'Programs of the last run could not be ended', describeError(error));
      if (!restartedSince(store.read)) {
        throw new OrcError('unavailable', 'Programs that agents started before could not be ended. Restart the computer, then try again');
      }
    }
    processesKilled = killed.length;
    store.tx(w => left.forEach(process => w.deleteProcess(process.ref)));
  }

  store.tx(w => {
    const at = clock();
    // Tokens lived in memory only, so nobody can present one any more.
    w.clearSessionTokens();

    const accounts = new Set<Id>();
    const turnsInterrupted = w.runningTurns().map(turn => turn.id);
    const reason = `${APP_NAME} was stopped while the agent was working`;
    for (const turnId of turnsInterrupted) {
      const session = need(w.session(need(w.turn(turnId), 'turn').sessionId), 'session');
      approvals.expireTurn(w, turnId, at);
      const returned = w.endTurn(turnId, { outcome: 'interrupted', reason, at });
      if (returned.length > 0) emitIn(w, session, at, 'message.delivered', { messageIds: returned, turnId: null });
      emitIn(w, session, at, 'turn.ended', { turnId, sessionId: session.id, outcome: 'interrupted', reason });
      accounts.add(session.accountId);
    }

    for (const account of w.accounts()) {
      if (account.status !== 'signing_in') continue;
      w.updateAccount(account.id, { status: 'signed_out' });
      accounts.add(account.id);
    }
    for (const id of accounts) if (w.account(id)?.removedAt === null) emitAccount(w, id, at);

    if (turnsInterrupted.length > 0 || processesKilled > 0) {
      w.emit({ type: 'recovery.finished', payload: { turnsInterrupted, processesKilled }, projectId: null, at });
      log('info', 'Recovered from the last run', { turns: turnsInterrupted.length, processes: processesKilled });
    }
  });
};
