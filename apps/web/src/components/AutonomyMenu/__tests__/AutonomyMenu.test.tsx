import { AUTONOMY, type Autonomy, type ProjectView } from '@orc/contracts';
import { fireEvent, screen } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import type { Answers } from '../../../testing/daemon';
import { project, snapshot } from '../../../testing/fixtures';

const PUT = 'PUT /api/projects/p1/autonomy';

const setup = async (own: Partial<ProjectView>, answers: Answers = {}) => {
  const app = await openApp('/projects/p1', { 'GET /api/projects/p1/snapshot': snapshot({ project: project(own) }), [PUT]: project(), ...answers });
  fireEvent.click(screen.getByRole('button', { name: /^approvals.(autonomy.)?current/ }));
  return app;
};
const choice = (level: Autonomy) => screen.getByRole<HTMLButtonElement>('menuitemradio', { name: new RegExp(`autonomy.${level}.name`) });
const chosen = () => screen.getAllByRole('menuitemradio').map(item => item.getAttribute('aria-checked') === 'true');
const click = async (element: HTMLElement) => {
  fireEvent.click(element);
  await settle();
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AutonomyMenu', () => {
  it('should show what the single settings come to, and a mix as one', async () => {
    await setup(AUTONOMY.lead);
    expect(chosen()).toEqual([false, true, false]);
    expect(screen.getByText('approvals.autonomy.note')).toBeTruthy();
  });

  it('should mark none for a mix of the owner', async () => {
    await setup({ approvalMode: 'full', mergePolicy: 'manual' });
    expect(chosen()).toEqual([false, false, false]);
    expect(screen.getByText(/autonomy.custom.detail/)).toBeTruthy();
  });

  it('should change it at once, and ask before the team works on its own', async () => {
    const { daemon } = await setup(AUTONOMY.ask);
    await click(choice('lead'));
    expect(daemon.changes()).toEqual([{ call: PUT, body: { level: 'lead' } }]);

    fireEvent.click(screen.getByRole('button', { name: /^approvals.autonomy.current/ }));
    await click(choice('own'));
    expect(daemon.changes()).toHaveLength(1);
    expect(screen.getByText('approvals.autonomy.confirm.merges')).toBeTruthy();
    await click(screen.getByRole('button', { name: 'approvals.confirm.action' }));
    expect(daemon.changes()[1]).toEqual({ call: PUT, body: { level: 'own' } });
  });

  it('should say that every merge comes to the owner where there are no checks', async () => {
    await setup({ ...AUTONOMY.own, config: { found: false, gates: [], hash: null, error: null } });
    expect(screen.getByText('approvals.autonomy.no_gates approvals.autonomy.note')).toBeTruthy();
  });

  it('should only let a phone take rights away, and still say what always comes to the owner', async () => {
    await setup(AUTONOMY.lead, { 'GET /api/auth/me': { device: {}, local: false } });
    expect(screen.getByText('approvals.autonomy.note approvals.autonomy.only_pc')).toBeTruthy();
    expect((['ask', 'lead', 'own'] as const).map(level => choice(level).disabled)).toEqual([false, true, true]);
  });

  it('should only ask about commands where one agent works without the team', async () => {
    await setup({ mode: 'direct' });
    expect(screen.getByRole('menuitemradio', { name: /approvals.full.name/ })).toBeTruthy();
  });
});
