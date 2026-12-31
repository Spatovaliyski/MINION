import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../../../testing/app';
import { event, overview, project, session, snapshot, T0, task } from '../../../../../../../testing/fixtures';

const MINUTE = 60_000;
/** Seven that ended one after the other, the last one first, and one that was archived. */
const ended = Array.from({ length: 7 }, (_, i) => session({ id: `e${i}`, title: `Talk ${i}`, createdAt: T0 - 99 * MINUTE, endedAt: T0 - i * MINUTE }));
const archived = session({ id: 'x1', title: 'Put away', endedAt: T0 - 3 * MINUTE, archivedAt: T0 });
const projects = [project(), project({ id: 'p2', name: 'second' })];

const setup = (sessions = [session(), ...ended], put = [archived]) =>
  openApp('/projects/p1', {
    'GET /api/overview': overview({ projects, sessions: [session()] }),
    'GET /api/projects/p1/snapshot': snapshot({ sessions, tasks: [task({ id: 't1', title: 'The login form', state: 'merged' })] }),
    'GET /api/projects/p1/sessions': { sessions: put },
  });
const nav = () => within(screen.getByRole('navigation', { name: 'sidebar.projects' }));
const titles = () => nav().queryAllByRole('link').flatMap(link => /Talk \d|Put away|The login form/.exec(link.textContent)?.[0] ?? []);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PastSessions', () => {
  it('should list the newest ones below the active work with nothing pressed, and load none of a folded project', async () => {
    const { daemon } = await setup();

    expect(titles()).toEqual(['Talk 0', 'Talk 1', 'Talk 2', 'Talk 3', 'Talk 4']);
    const lead = nav().getAllByRole('link').findIndex(link => link.getAttribute('href') === '/projects/p1');
    expect(lead).toBe(0);
    expect(daemon.calls.filter(({ call }) => call.includes('/p2/'))).toEqual([]);
  });

  it('should show more, archived ones among them, and go back to a few', async () => {
    await setup();

    fireEvent.click(nav().getByRole('button', { name: 'sidebar.more' }));
    expect(titles()).toEqual(['Talk 0', 'Talk 1', 'Talk 2', 'Talk 3', 'Put away', 'Talk 4', 'Talk 5', 'Talk 6']);
    expect(nav().queryByRole('button', { name: 'sidebar.more' })).toBeNull();

    fireEvent.click(nav().getByRole('button', { name: 'sidebar.fewer' }));
    expect(titles()).toHaveLength(5);
  });

  it('should have a session as soon as it ends, and lose one that goes on', async () => {
    const { daemon } = await setup([session()], []);
    expect(nav().queryByText('sidebar.earlier')).toBeNull();

    act(() => daemon.sendEvents(event(11, 'session.updated', { session: session({ title: 'Talk 9', endedAt: T0 }) })));
    await settle();
    expect(titles()).toEqual(['Talk 9']);

    act(() => daemon.sendEvents(event(12, 'session.updated', { session: session({ title: 'Talk 9' }) })));
    await settle();
    expect(titles()).toEqual([]);
    expect(nav().queryByText('sidebar.earlier')).toBeNull();
  });

  it('should say what a session was about, who it was with and when it ended', async () => {
    await setup([session({ id: 'w1', taskId: 't1', role: 'frontend', title: 'First words', endedAt: T0 })], []);

    const row = nav().getByRole('link', { name: /The login form/ });
    expect(row.getAttribute('href')).toBe('/projects/p1/sessions/w1');
    expect(row.textContent).toMatch(/^The login form \S* · /);
    expect(within(row).getByTitle(/The login form\s.* · sidebar\.ended_at/)).toBeTruthy();
  });
});
