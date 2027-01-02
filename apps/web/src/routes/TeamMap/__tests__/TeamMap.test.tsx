import { SYSTEM_POLL_MS } from '@orc/contracts';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { account, approval, event, overview, project, session, snapshot, T0, task } from '../../../testing/fixtures';
import { installLayout } from '../../../testing/layout';
import { setViewport } from '../../../testing/viewport';

const role = (name: string, title: string, bindings = [{ accountId: 'a1', rank: 0, model: null }]) => ({
  projectId: 'p1',
  name,
  title,
  access: 'write' as const,
  instructions: '',
  bindings,
  reportsTo: 'lead' as const,
  contacts: [] as string[],
  active: true,
});
const roles = [{ ...role('lead', 'Manager'), access: 'read' as const }, role('developer', 'Developer'), role('tester', 'Tester', [])];
const running = task({ role: 'developer', state: 'running', sessionId: 's2' });
const waiting = task({ id: 't2', title: 'Test it', role: 'tester', wait: [{ code: 'dependency', text: 'Waits for "Build the login form"', until: null }] });
const lead = session({ runningTurn: { id: 'x', startedAt: T0 } });
const worker = session({ id: 's2', taskId: 't1', accountId: 'a2', runningTurn: { id: 'y', startedAt: T0 }, todo: { turnId: 'y', steps: [{ text: 'Write the form', state: 'doing' }] } });
const second = project({ id: 'p2', name: 'second', leadWait: [{ code: 'slots', text: 'Another Manager is working', until: null }] });

const answers = {
  'GET /api/overview': overview({
    projects: [project(), second],
    accounts: [account(), account({ id: 'a2', alias: 'Claude Home', provider: 'claude' })],
    sessions: [lead, worker],
    tasks: [running, waiting],
  }),
  'GET /api/projects/p1/snapshot': snapshot({ roles, sessions: [lead, worker], tasks: [running, waiting] }),
  'GET /api/projects/p2/snapshot': snapshot({ project: second, sessions: [], leadSessionId: null }),
};
const main = () => within(screen.getByRole('main'));
const card = (name: string) => main().getByRole('heading', { name }).closest<HTMLElement>('[data-role], [data-manager]')!;
// The lines of the map, not those of an icon.
const lines = (container: HTMLElement) => [...container.querySelectorAll('main svg:not(.lucide) > path[d^="M"]:not([fill])')].filter(path => !path.closest('[data-manager]'));
const working = (container: HTMLElement) => lines(container).filter(path => path.classList.contains('working'));

beforeEach(() => {
  installLayout();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('TeamMap', () => {
  it('should show the Manager and what each worker does or waits for', async () => {
    const { container } = await openApp('/projects/p1/map', answers);

    expect(card('Manager').textContent).toContain('teamMap.state.working');
    // The account the Manager runs on, and how far the tasks are: three of the project's own count and the two open ones.
    expect(card('Manager').textContent).toContain('Codex Work');
    expect(card('Manager').textContent).toContain('task.progress');
    expect(card('Manager').querySelectorAll('[aria-hidden] > span')).toHaveLength(5);
    expect(card('Developer').textContent).toContain('todo.line');
    // The account at work, not the role's first choice.
    expect(card('Developer').textContent).toContain('Claude Home');
    expect(card('Tester').textContent).toContain('Waits for "Build the login form"');
    expect(card('Tester').textContent).toContain('team.card.no_account');
    // From you to the Manager and from it to both roles, violet only to the one that works.
    expect(lines(container)).toHaveLength(3);
    expect(working(container)).toHaveLength(1);
  });

  it('should lead from a role without an account to the team', async () => {
    const { router } = await openApp('/projects/p1/map', answers);

    fireEvent.click(within(card('Tester')).getByRole('button', { name: 'teamMap.choose_account' }));
    await settle();

    expect(router.state.location.pathname).toBe('/projects/p1/team');
  });

  it('should say how much waits for you at the top, and what the colours mean', async () => {
    await openApp('/projects/p1/map', {
      ...answers,
      'GET /api/overview': overview({ accounts: [account()], tasks: [running], approvals: [approval({ taskId: 't1' })] }),
    });

    expect(main().getByText('teamMap.you').parentElement!.textContent).toContain('teamMap.needs');
    expect(within(main().getByRole('list', { name: 'teamMap.legend.title' })).getAllByRole('listitem')).toHaveLength(5);
  });

  it('should not list a closed task as something a role is busy with', async () => {
    const closed = task({ role: 'developer', state: 'closed', title: 'Old question' });
    await openApp('/projects/p1/map', { ...answers, 'GET /api/projects/p1/snapshot': snapshot({ roles, sessions: [lead], tasks: [closed] }) });

    expect(main().queryByRole('link', { name: 'Old question' })).toBeNull();
    // Only the one with an account: the other says why it does nothing.
    expect(main().getAllByText('teamMap.idle')).toHaveLength(1);
  });

  it('should show who works for you and who may ask whom', async () => {
    const [manager, developer, tester] = roles as [(typeof roles)[number], (typeof roles)[number], (typeof roles)[number]];
    const changed = [{ ...manager, contacts: ['tester'] }, { ...developer, reportsTo: 'owner' as const, contacts: ['tester'] }, tester];
    const { container } = await openApp('/projects/p1/map', { ...answers, 'GET /api/projects/p1/snapshot': snapshot({ roles: changed, sessions: [lead, worker], tasks: [running, waiting] }) });

    expect(card('Developer').textContent).toContain('teamMap.reports_to_you');
    expect(card('Tester').textContent).not.toContain('teamMap.reports_to_you');
    // The Manager and the Developer.
    expect(main().getAllByText('teamMap.contacts')).toHaveLength(2);
    // It stands beside the Manager, not below it.
    expect(card('Developer').closest('[data-team]')).toBeNull();
    expect(card('Tester').closest('[data-team]')).not.toBeNull();
    // The Developer works, but not for the Manager.
    expect(working(container)).toHaveLength(0);
    expect(lines(container)).toHaveLength(3);
  });

  it('should draw a role that changes sides anew', async () => {
    const { container, daemon } = await openApp('/projects/p1/map', answers);
    const path = () => lines(container).map(line => line.getAttribute('d'));
    const before = path();
    // jsdom lays nothing out, so a place is made up: whoever stands beside the Manager is further right.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const left = this.matches('[data-role]') && !this.closest('[data-team]') ? 500 : 0;
      return { left, top: 0, width: 100, height: 100 } as DOMRect;
    });

    // The one that doesn't work, so that nothing else about the lines changes.
    const changed = roles.map(row => (row.name === 'tester' ? { ...row, reportsTo: 'owner' as const } : row));
    act(() => daemon.sendEvents(event(11, 'roles.updated', { projectId: 'p1', roles: changed, direct: null })));
    await settle();

    expect(path()).not.toEqual(before);
    expect(path().some(d => d!.includes('550'))).toBe(true);
  });

  it('should keep the number of workers fresh on a phone, where no rail does it', async () => {
    setViewport(375);
    const interval = vi.spyOn(window, 'setInterval');
    await openApp('/projects/p1/map', answers);

    // A phone has them in its top bar.
    expect(screen.getByText('teamMap.subtitle')).toBeTruthy();
    // The switch is above the map there, so that the top bar has room for that line. It comes first, as in any list.
    expect(main().getByRole('switch', { name: 'teamMap.all' }).closest('label')!.classList).not.toContain('label-first');
    expect(interval.mock.calls.map(([, ms]) => ms)).toContain(SYSTEM_POLL_MS);
  });

  it('should show all projects at once and say so in the address', async () => {
    const { router } = await openApp('/projects/p1/map', answers);
    expect(main().queryByRole('heading', { name: 'second' })).toBeNull();

    // At the end of the header the label comes first.
    expect(main().getByRole('switch', { name: 'teamMap.all' }).closest('label')!.classList).toContain('label-first');

    fireEvent.click(main().getByRole('switch', { name: 'teamMap.all' }));
    await settle();

    expect(router.state.location.search).toBe('?all=1');
    const region = within(main().getByRole('region', { name: 'second' }));
    expect(region.getByText('Another Manager is working')).toBeTruthy();
    expect(region.getByRole('link', { name: 'teamMap.to_board' }).getAttribute('href')).toBe('/projects/p2/board');
    expect(main().getByRole('region', { name: 'demo' })).toBeTruthy();
    // Once for the page.
    expect(main().getAllByText('teamMap.legend.title')).toHaveLength(1);
  });

  it('should have nothing to switch with a single project', async () => {
    await openApp('/projects/p1/map', { 'GET /api/projects/p1/snapshot': snapshot({ roles }) });
    expect(main().queryByRole('switch')).toBeNull();
    expect(main().getAllByText('teamMap.idle')).toHaveLength(1);
  });
});
