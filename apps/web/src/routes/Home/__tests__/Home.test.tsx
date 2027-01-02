import { screen } from '@testing-library/react';
import { openApp } from '../../../testing/app';
import { linked, machine, overview } from '../../../testing/fixtures';

afterEach(() => void vi.unstubAllGlobals());

const lending = { ...machine().lending, mode: 'checks' as const };
const empty = { 'GET /api/overview': overview({ projects: [], sessions: [], tasks: [] }), 'GET /api/lent-work': { running: [], ended: [] } };
const open = async (answers: object, without: object = empty) => (await openApp('/', { ...without, ...answers })).router.state.location.pathname;

describe('Home', () => {
  it('should open on the work for others where there is no project and something is lent, also without an account', async () => {
    expect(await open(linked([machine({ lending })]))).toBe('/work');
    expect(screen.getByText('lentWork.none')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'lentWork.add_project' }).getAttribute('href')).toBe('/projects/new');
  });

  it('should open there with accounts to sign in to missing', async () => {
    const without = { ...empty, 'GET /api/overview': overview({ projects: [], sessions: [], tasks: [], accounts: [] }) };
    expect(await open(linked([machine({ lending })]), without)).toBe('/work');
    document.body.innerHTML = '';
    expect(await open(linked([machine()]), without)).toBe('/start');
  });

  it.each([
    ['lends nothing', linked([machine()])],
    ['has nothing linked', linked([])],
    ['does not answer about it', {}],
  ])('should open as before on a computer that %s', async (_, answers) => {
    expect(await open(answers)).toBe('/');
    expect(screen.getByText('setup.heading_first')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /lentWork/ })).toBeNull();
  });

  it('should open the first project where there is one', async () => {
    expect(await open(linked([machine({ lending })]), {})).toBe('/projects/p1');
  });
});
