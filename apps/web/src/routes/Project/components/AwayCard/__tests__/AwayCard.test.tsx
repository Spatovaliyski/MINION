import type { Away, AwayItem } from '@orc/contracts';
import { fireEvent, screen } from '@testing-library/react';
import { AWAY_MS } from 'hooks/useAway';
import { openApp, settle } from '../../../../../testing/app';
import { snapshot, task } from '../../../../../testing/fixtures';

const SEEN = 'minion.seen.p1';
const AWAY = 'GET /api/projects/p1/away';
const ACT = 'POST /api/tasks/t1/actions';
const row = { at: 5, projectId: 'p1', taskId: 't1', taskTitle: 'Login page' };
const merged: AwayItem = { ...row, id: 't1', kind: 'merged', by: 'lead', reason: 'Small and tested' };
const declined: AwayItem = { ...row, id: 'a1', kind: 'request', title: 'git push --force', did: 'declined', by: 'nobody', reason: null };
const setup = (away: Away, agoMs: number, tasks = [task({ state: 'merged' })]) => {
  window.localStorage.setItem(SEEN, String(Date.now() - agoMs));
  return openApp('/projects/p1', { [AWAY]: away, [ACT]: task({ id: 't2', takesBack: 't1' }), 'GET /api/projects/p1/snapshot': snapshot({ tasks }) });
};

afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe('AwayCard', () => {
  it('should list who did what and why after a break, until it is closed', async () => {
    await setup({ items: [merged, declined], count: 2 }, AWAY_MS);
    expect(screen.getByText('Small and tested')).toBeTruthy();
    expect(screen.getByText('git push --force')).toBeTruthy();
    expect(screen.getByText(/away.merged.lead/)).toBeTruthy();
    expect(screen.getByText(/away.request.nobody_declined/)).toBeTruthy();
    // Kept until then, so a reload shows it again.
    expect(Date.now() - Number(window.localStorage.getItem(SEEN))).toBeGreaterThanOrEqual(AWAY_MS);

    fireEvent.click(screen.getByRole('button', { name: 'away.close' }));
    expect(screen.queryByText('away.title')).toBeNull();
    expect(Date.now() - Number(window.localStorage.getItem(SEEN))).toBeLessThan(AWAY_MS);
  });

  it('should take a merge back, and not offer it twice', async () => {
    const { daemon } = await setup({ items: [merged], count: 1 }, AWAY_MS);
    fireEvent.click(screen.getByRole('button', { name: 'away.take_back_of' }));
    await settle();
    expect(daemon.changes()).toEqual([{ call: ACT, body: { action: 'take_back' } }]);
  });

  it('should lead to the task that takes it back', async () => {
    await setup({ items: [merged], count: 1 }, AWAY_MS, [task({ state: 'merged' }), task({ id: 't2', state: 'verifying', takesBack: 't1' })]);
    expect(screen.queryByRole('button', { name: 'away.take_back_of' })).toBeNull();
    expect(screen.getByRole('link', { name: 'away.taking_back' })).toBeTruthy();
  });

  it('should say nothing after a short break', async () => {
    await setup({ items: [merged], count: 1 }, AWAY_MS - 60_000);
    expect(screen.queryByText('away.title')).toBeNull();
  });
});
