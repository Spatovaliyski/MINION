import type { ApprovalMode } from '@orc/contracts';
import { fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { failWith, type Answers } from '../../../testing/daemon';
import { project, snapshot } from '../../../testing/fixtures';

const PUT = 'PUT /api/projects/p1/approval-mode';

/** In the message box of an agent without the team, where it stands alone. */
const setup = async (approvalMode: ApprovalMode, answers: Answers = {}) => {
  const app = await openApp('/projects/p1', { 'GET /api/projects/p1/snapshot': snapshot({ project: project({ approvalMode, mode: 'direct' }) }), [PUT]: project(), ...answers });
  fireEvent.click(screen.getByRole('button', { name: /^approvals.current/ }));
  return app;
};
const choice = (mode: ApprovalMode) => screen.getByRole<HTMLButtonElement>('menuitemradio', { name: new RegExp(`approvals.${mode}.name`) });
const click = async (element: HTMLElement) => {
  fireEvent.click(element);
  await settle();
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ApprovalMenu', () => {
  it('should mark the mode of the project and say what each one does', async () => {
    await setup('auto');

    expect(screen.getAllByRole('menuitemradio').map(item => item.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    expect(within(choice('ask')).getByText('approvals.ask.detail')).toBeTruthy();
    expect(screen.getByText('approvals.note')).toBeTruthy();
  });

  it('should change the mode at once, and do nothing for the same one', async () => {
    const { daemon } = await setup('ask');
    await click(choice('ask'));
    expect(daemon.changes()).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: /^approvals.current/ }));
    await click(choice('auto'));
    expect(daemon.changes()).toEqual([{ call: PUT, body: { mode: 'auto' } }]);
  });

  it('should warn before full access is turned on', async () => {
    const { daemon } = await setup('ask');

    await click(choice('full'));
    expect(screen.getByText('approvals.confirm.warning')).toBeTruthy();
    // What MINION still stops, and what it can't see.
    expect(screen.getByText('approvals.confirm.check')).toBeTruthy();
    expect(screen.getByText('approvals.confirm.manager')).toBeTruthy();
    expect(screen.getByText('approvals.confirm.limits')).toBeTruthy();
    expect(daemon.changes()).toEqual([]);
    await click(screen.getByRole('button', { name: 'approvals.confirm.action' }));

    expect(daemon.changes()).toEqual([{ call: PUT, body: { mode: 'full' } }]);
  });

  it('should keep asking when full access could not be turned on', async () => {
    await setup('ask', { [PUT]: failWith('internal') });
    await click(choice('full'));
    await click(screen.getByRole('button', { name: 'approvals.confirm.action' }));

    expect(screen.getByText('approvals.confirm.warning')).toBeTruthy();
  });

  it('should only show the modes on a phone, and say why', async () => {
    await setup('full', { 'GET /api/auth/me': { device: {}, local: false } });

    expect(screen.getAllByRole<HTMLButtonElement>('menuitemradio').every(item => item.disabled)).toBe(true);
    expect(screen.getByText('approvals.only_pc')).toBeTruthy();
  });
});
