import type { OpeningView } from '@orc/contracts';
import { fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { failWith, type Answers } from '../../../testing/daemon';
import { overview, project, snapshot, task } from '../../../testing/fixtures';

const READ = 'GET /api/projects/p1/open';
const OPEN = 'POST /api/projects/p1/open';
const opening = (o: Partial<OpeningView> = {}): OpeningView => ({
  hasFolder: true,
  editors: ['vscode', 'zed'],
  page: { name: 'GitHub', address: 'github.com/me/shop' },
  pageProblem: null,
  ...o,
});
const setup = (answers: Answers = {}, path = '/projects/p1/board') => openApp(path, { [READ]: opening(), [OPEN]: { ok: true }, ...answers });
const phone = { device: { id: 'd2', name: 'Phone', kind: 'remote', createdAt: 1, lastSeenAt: 1, revokedAt: null }, local: false };

const show = async (name = 'open.title') => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settle();
};
const items = () => screen.getAllByRole<HTMLButtonElement>('menuitem');
const names = () => items().map(item => `${item.textContent}${item.disabled ? ' (off)' : ''}`);
const press = async (name: RegExp) => {
  fireEvent.click(screen.getByRole('menuitem', { name }));
  await settle();
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OpenMenu', () => {
  it('should offer what the PC can open, and ask for it only when it is opened', async () => {
    const { daemon } = await setup();
    expect(daemon.calls.some(({ call }) => call === READ)).toBe(false);

    await show();

    expect(names()).toEqual(['open.files', 'open.terminal', 'open.pagegithub.com/me/shop', 'open.editor.vscode', 'open.editor.zed']);
    expect(document.activeElement?.textContent).toBe('open.files');
  });

  it.each([
    [/open\.files/, 'files'],
    [/open\.terminal/, 'terminal'],
    [/open\.page/, 'page'],
    [/open\.editor\.zed/, 'zed'],
  ])('should send only the name of the entry for %s', async (name, entry) => {
    const { daemon } = await setup();
    await show();

    await press(name);

    expect(daemon.changes()).toEqual([{ call: OPEN, body: { entry } }]);
  });

  it('should say why something is not possible', async () => {
    await setup({ [READ]: opening({ hasFolder: false, editors: [], page: null, pageProblem: 'no_remote' }) });

    await show();

    expect(names()).toEqual([
      'open.filesopen.problem.no_folder (off)',
      'open.terminalopen.problem.no_folder (off)',
      'open.no_pageopen.problem.no_remote (off)',
      'open.no_editoropen.problem.no_editor (off)',
    ]);
  });

  it('should tell the owner when it did not work', async () => {
    await setup({ [READ]: failWith('unavailable'), [OPEN]: failWith('rule_broken') });
    await show();
    expect(names()).toEqual(['open.files', 'open.terminal']);

    await press(/open\.files/);

    expect(screen.getByText('open.failed.gone')).toBeTruthy();
  });

  it('should not be there on another device, also not beside the project', async () => {
    const { daemon } = await setup({ 'GET /api/auth/me': phone });

    expect(screen.queryByRole('button', { name: 'open.title' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'sidebar.project_actions' }));
    await settle();

    expect(names()).toEqual(['sidebar.rename', 'sidebar.settings', 'projectSettings.remove.action']);
    expect(daemon.calls.some(({ call }) => call === READ)).toBe(false);
  });

  it.each([
    ['team', 'lead'],
    ['direct', 'role:direct-agent'],
  ] as const)('should open the preview of the desktop app for the chat of a project with mode %s', async (mode, to) => {
    const openPreview = vi.fn(async () => {});
    vi.stubGlobal('minionDesktop', { openPreview, onMark: vi.fn() });
    await setup({ 'GET /api/overview': overview({ projects: [project({ mode })] }) });
    await show();

    await press(/open\.preview/);

    expect(openPreview).toHaveBeenCalledWith('p1', to);
  });

  it('should have the same entries in the right-click menu of the project, by keyboard too', async () => {
    const { daemon } = await setup();
    const row = within(screen.getByRole('navigation', { name: 'sidebar.projects' })).getByRole('button', { name: /demo/ });

    fireEvent.contextMenu(row);
    await settle();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    await settle();

    const list = within(screen.getByRole('menu', { name: 'open.title' }));
    expect(list.getAllByRole('menuitem')).toHaveLength(5);
    expect(document.activeElement?.textContent).toBe('open.files');
    fireEvent.click(document.activeElement!);
    await settle();
    expect(daemon.changes()).toEqual([{ call: OPEN, body: { entry: 'files' } }]);
  });

  describe('of a task', () => {
    const openTask = (worktree: string | null) => {
      const row = task({ state: 'running', worktree });
      const detail = { task: row, brief: 'Do it', acceptance: 'Done', baseSha: null, submissionSummary: null, report: null, handoff: null, gateRuns: [], sessions: [], questions: [], messages: [] };
      return setup({ 'GET /api/projects/p1/snapshot': snapshot({ tasks: [row] }), 'GET /api/tasks/t1': detail, [READ]: opening({ page: null }) }, '/projects/p1/board?task=t1');
    };

    it('should open its own folder and say that an agent may be working there', async () => {
      const { daemon } = await openTask('/trees/t1');

      await show('open.task_title');

      expect(names()).toEqual(['open.files', 'open.terminal', 'open.editor.vscode', 'open.editor.zed']);
      expect(screen.getByText('open.task_note')).toBeTruthy();
      await press(/open\.terminal/);
      expect(daemon.changes()).toEqual([{ call: OPEN, body: { entry: 'terminal', taskId: 't1' } }]);
    });

    it('should offer nothing while it has none', async () => {
      await openTask(null);

      expect(screen.queryByRole('button', { name: 'open.task_title' })).toBeNull();
    });
  });
});
