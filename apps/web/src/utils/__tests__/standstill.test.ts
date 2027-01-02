import { approval, hold, overview, project, session, task } from '../../testing/fixtures';
import { STANDSTILL_MS, standstills } from '../standstill';

const at = 1_000;
const later = at + STANDSTILL_MS;
const waiting = task({ state: 'ready', stateSince: at, updatedAt: at, wait: [{ code: 'quota', text: 'Full', until: null }] });
const causes = (views: Parameters<typeof overview>[0], now = later) => standstills(overview({ projects: [project()], tasks: [waiting], ...views }), now).map(({ cause }) => cause);

describe('standstills', () => {
  it('should name what keeps the work, once nothing has moved for the time', () => {
    expect(causes({}, later - 1)).toEqual([]);
    expect(causes({})).toEqual(['limit']);
    expect(causes({ tasks: [{ ...waiting, wait: [] }] })).toEqual(['other']);
    expect(causes({ projects: [project({ leadPausedReason: 'Too many turns' })] })).toEqual(['paused']);
    expect(causes({ tasks: [waiting, task({ id: 't2', state: 'needs_owner', stateSince: at, updatedAt: at })] })).toEqual(['you']);
  });

  it('should not count a turn that waits for an answer as movement, but every other', () => {
    const working = session({ runningTurn: { id: 'turn1', startedAt: at } });
    expect(causes({ sessions: [working] })).toEqual([]);
    expect(causes({ sessions: [working], approvals: [approval({ turnId: 'turn1', createdAt: at })] })).toEqual(['you']);
  });

  it('should stay quiet without open work, and while the owner has paused it', () => {
    expect(causes({ tasks: [] })).toEqual([]);
    expect(causes({ holds: [hold({ kind: 'owner_paused', createdBy: 'owner', taskId: null })] })).toEqual([]);
  });
});
