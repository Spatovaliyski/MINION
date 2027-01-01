import type { HandoverReview, HandoverView, ProjectView } from '@orc/contracts';
import { fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { failWith, type Answers } from '../../../testing/daemon';
import { installDialog } from '../../../testing/dialog';
import { handover, linked, machine, overview, project, snapshot } from '../../../testing/fixtures';
import { installLayout } from '../../../testing/layout';

vi.mock('@orc/contracts', async load => ({ ...(await load<object>()), LINK_ENABLED: true }));
beforeAll(installDialog);
beforeEach(installLayout);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const ACCEPT = 'POST /api/handovers/h1/accept';
const CONFIRM = 'POST /api/handovers/h1/confirm';
const review: HandoverReview = {
  handoverId: 'h1',
  projectId: 'p1',
  name: 'demo',
  rootPath: 'D:/code/demo',
  before: { mergePolicy: 'auto', pushPolicy: 'ask', approvalMode: 'full', copyFiles: ['.env'] } as HandoverReview['before'],
  rules: 'Be <b>kind</b>',
  roles: [{ name: 'dev', title: 'Developer', instructions: 'Write code' }],
  config: { baseBranch: 'main', setup: 'npm ci', setupTimeoutSec: 900, gates: [{ name: 'test', run: 'npm test', timeoutSec: 900, exclusive: false, beforeReview: true }], protectedPaths: [], hash: 'h' } as HandoverReview['config'],
  missingAccounts: [{ role: 'dev', provider: 'codex', auth: 'subscription', alias: 'Work' }],
};

/** In the dock of the Manager's chat, where the owner looks. */
const open = async (moves: HandoverView[], o: Partial<ProjectView> = {}, answers: Answers = {}) => {
  const view = project(o);
  const { daemon } = await openApp('/projects/p1', {
    ...linked([machine()], moves),
    'GET /api/overview': overview({ projects: [view] }),
    'GET /api/projects/p1/snapshot': snapshot({ project: view }),
    ...answers,
  });
  // A card that has just come takes no press, so that none is meant for what was there before.
  await settle(650);
  return daemon;
};
const press = async (name: string, where: Pick<typeof screen, 'getByRole'> = screen) => {
  fireEvent.click(where.getByRole('button', { name }));
  await settle();
};
const dialog = () => within(screen.getByRole('dialog'));

describe('a project that is offered to this computer', () => {
  const offered = handover({ direction: 'in', projectId: 'p9', projectName: 'shop', expiresAt: Date.now() + 600_000 });

  it('should stand above the message box, and be taken only with a folder', async () => {
    const daemon = await open([offered], {}, { [ACCEPT]: offered });
    expect(screen.getByRole('group', { name: 'mainComputer.proposal.title: shop' })).toBeTruthy();

    await press('mainComputer.proposal.accept');
    await press('mainComputer.proposal.submit', dialog());
    expect(dialog().getByText('mainComputer.proposal.folder_missing')).toBeTruthy();
    expect(daemon.changes()).toEqual([]);

    fireEvent.change(dialog().getByRole('textbox'), { target: { value: 'D:/code/shop' } });
    fireEvent.submit(dialog().getByRole('textbox').closest('form')!);
    await settle();
    expect(daemon.changes()).toEqual([{ call: ACCEPT, body: { rootPath: 'D:/code/shop' } }]);
  });

  it('should be declined at once', async () => {
    const daemon = await open([offered], {}, { 'POST /api/handovers/h1/cancel': offered });
    await press('mainComputer.proposal.refuse');
    expect(daemon.changes().map(({ call }) => call)).toEqual(['POST /api/handovers/h1/cancel']);
  });

  it('should be decided on the PC itself', async () => {
    await open([offered], {}, { 'GET /api/auth/me': { device: {}, local: false } });
    expect(screen.getByText('mainComputer.only_pc')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'mainComputer.proposal.accept' })).toBeNull();
  });
});

describe('a project that has arrived', () => {
  const arrived = handover({ direction: 'in', state: 'done', needsConfirmation: true });
  const main = { main: { state: 'arrived', machineId: 'm1', epoch: 2 } } as const;

  it('should show all that would run here before it may', async () => {
    const daemon = await open([arrived], main, { 'GET /api/handovers/h1/review': review, [CONFIRM]: project() });
    expect(screen.getByText('mainComputer.read_only_decide')).toBeTruthy();
    await press('mainComputer.arrived.open');

    expect(dialog().getByText(/npm ci\s+test: npm test/)).toBeTruthy();
    // Written on another computer, so never markup.
    expect(dialog().getByText('Be <b>kind</b>')).toBeTruthy();
    expect(dialog().getByText('Write code')).toBeTruthy();
    expect(dialog().getByText('approvals.full.name')).toBeTruthy();
    expect(dialog().getByText('.env')).toBeTruthy();
    expect(dialog().getByText('mainComputer.arrived.account')).toBeTruthy();
    await press('mainComputer.arrived.submit', dialog());

    expect(daemon.changes().map(({ call }) => call)).toEqual([CONFIRM]);
  });

  it('should not take a yes to what could not be shown', async () => {
    await open([arrived], main, { 'GET /api/handovers/h1/review': failWith('internal') });
    await press('mainComputer.arrived.open');

    expect(dialog().getByRole('alert').textContent).toBe('mainComputer.arrived.failed');
    expect(dialog().getByRole<HTMLButtonElement>('button', { name: 'mainComputer.arrived.submit' }).disabled).toBe(true);
  });
});

it('should choose between two computers that both claim the project, with nothing chosen at first', async () => {
  const daemon = await open([], { main: { state: 'conflict', machineId: 'm1', epoch: 2 } }, { 'POST /api/projects/p1/main': project() });
  await press('mainComputer.conflict.open');
  expect(dialog().getByRole<HTMLButtonElement>('button', { name: 'mainComputer.conflict.submit' }).disabled).toBe(true);

  fireEvent.click(dialog().getByRole('radio', { name: /conflict\.there/ }));
  await press('mainComputer.conflict.submit', dialog());
  expect(daemon.changes()).toEqual([{ call: 'POST /api/projects/p1/main', body: { main: 'there' } }]);
});
