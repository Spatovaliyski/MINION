import { EditorView } from '@codemirror/view';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { clearDesks } from 'utils/fileDesk';
import { openApp, settle } from '../../../testing/app';
import { failWith } from '../../../testing/daemon';
import { overview, project, session, snapshot, task } from '../../../testing/fixtures';
import { installLayout } from '../../../testing/layout';

const SHA = 'a'.repeat(40);
const [OLD, NEW] = ['b'.repeat(64), 'c'.repeat(64)];
const tree = (o: object = {}) => ({ sha: SHA, source: 'folder', paths: ['.env', 'notes.md', 'src/app.ts', 'src/lib/util.ts'], changed: ['src/lib/util.ts'], isCut: false, ...o });
const file = (o: object = {}) => ({ sha: SHA, text: 'const a = 1;\r\nconst b = 2;\r\n', isCut: false, hidden: null, hash: OLD, readOnly: null, ...o });
const FILES = 'GET /api/projects/p1/files';
const FILE = 'GET /api/projects/p1/file';
const SAVE = 'PUT /api/projects/p1/file';
const SYMBOL = 'GET /api/projects/p1/symbol';

const open = async (answers = {}, tasks = [task()], address = '', o: object = {}) => {
  window.localStorage.setItem('minion.side-panel', 'files');
  const app = await openApp(`/projects/p1/board${address}`, {
    'GET /api/overview': overview({ projects: [project()], tasks }),
    'GET /api/projects/p1/snapshot': snapshot({ tasks, ...o }),
    [FILES]: tree(),
    [FILE]: file(),
    ...answers,
  });
  if (address === '') fireEvent.click(screen.getByRole('button', { name: 'workspace.toggle_panel' }));
  else fireEvent.click(panel().getByRole('radio', { name: 'sidePanel.files' }));
  await settle();
  return app;
};
const panel = () => within(screen.getByRole('complementary', { name: 'workspace.panel' }));
const theTree = () => panel().getByRole('tree');
/** In a narrow panel, as here, the tree is behind an open file. */
const names = () => panel().getAllByRole('treeitem', { hidden: true }).map(item => item.getAttribute('title'));
const key = (name: string) => fireEvent.keyDown(theTree(), { key: name });
const at = () => document.getElementById(theTree().getAttribute('aria-activedescendant')!)?.getAttribute('title');
const press = async (path: string) => {
  fireEvent.click(panel().getByTitle(path, { selector: '[role=treeitem]' } as never));
  await settle();
};

/** The editor arrives with a part of the program of its own. */
const editor = async (): Promise<EditorView> => {
  let found: EditorView | null = null;
  await waitFor(
    () => {
      const host = [...document.querySelectorAll('*')].find(({ shadowRoot }) => shadowRoot !== null);
      found = EditorView.findFromDOM(host!.shadowRoot!.querySelector<HTMLElement>('.cm-editor')!);
      expect(found).toBeTruthy();
    },
    { timeout: 10_000 },
  );
  return found!;
};
const type = (view: EditorView, text: string) => act(() => view.dispatch({ changes: { from: 0, insert: text } }));
const pressIn = async (view: EditorView, init: KeyboardEventInit) => {
  act(() => void view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, composed: true, cancelable: true, ...init })));
  await settle();
};
const saveKey = { key: 's', code: 'KeyS', keyCode: 83, ctrlKey: true } as KeyboardEventInit;

beforeEach(() => {
  installLayout();
  // jsdom lays nothing out, and the editor measures its text.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  // It calls itself Safari, where the editor asks for the selection in a way of its own.
  document.execCommand = () => false;
});
afterEach(() => {
  clearDesks();
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the tree', () => {
  it('should unfold folders in place, several at once, and mark what has changed', async () => {
    await open();
    expect(panel().getByText('files.of_folder')).toBeTruthy();
    expect(names()).toEqual(['src', '.env', 'notes.md']);
    await press('src');
    await press('src/lib');
    expect(names()).toEqual(['src', 'src/lib', 'src/lib/util.ts', 'src/app.ts', '.env', 'notes.md']);
    const row = panel().getByTitle('src/lib/util.ts');
    expect([row.getAttribute('aria-level'), within(row).getByText('files.changed')]).toEqual(['3', expect.anything()]);
    fireEvent.click(panel().getByRole('button', { name: 'files.collapse' }));
    expect(names()).toEqual(['src', '.env', 'notes.md']);
  });

  it('should follow the keys of a tree', async () => {
    await open();
    key('ArrowRight');
    key('ArrowRight');
    expect(at()).toBe('src/lib');
    key('ArrowLeft');
    expect(at()).toBe('src');
    key('End');
    expect(at()).toBe('notes.md');
    key('s');
    expect(at()).toBe('src');
    key('ArrowLeft');
    expect(names()).toEqual(['src', '.env', 'notes.md']);
    key('n');
    expect(at()).toBe('notes.md');
    key('Enter');
    await settle();
    expect(panel().getByRole('button', { name: 'files.close' })).toBeTruthy();
  });

  it('should go to a file by some letters of its name', async () => {
    await open();
    fireEvent.keyDown(theTree(), { key: 'p', code: 'KeyP', ctrlKey: true });
    const field = panel().getByRole('combobox', { name: 'files.find' });
    fireEvent.change(field, { target: { value: 'util:2' } });
    await settle();
    expect(panel().getAllByRole('option').map(option => option.getAttribute('title'))).toEqual(['src/lib/util.ts']);
    fireEvent.keyDown(field, { key: 'Enter' });
    const view = await editor();
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(2);
    // The tree shows where it is.
    expect(names()).toContain('src/lib/util.ts');
  });
});

describe('a file', () => {
  it('should be saved over the one that was opened', async () => {
    const { daemon } = await open({ [SAVE]: { hash: NEW } });
    await press('notes.md');
    const view = await editor();
    expect(view.state.doc.toString()).toBe('const a = 1;\nconst b = 2;\n');
    type(view, '// ');
    expect(panel().getByText('files.unsaved')).toBeTruthy();
    await pressIn(view, saveKey);
    expect(daemon.changes()).toMatchObject([{ body: { path: 'notes.md', text: '// const a = 1;\nconst b = 2;\n', hash: OLD } }]);
    expect(panel().queryByText('files.unsaved')).toBeNull();
    // Nothing to save.
    await pressIn(view, saveKey);
    expect(daemon.changes()).toHaveLength(1);
  });

  it('should ask when somebody else has changed it, and then take either side', async () => {
    const { daemon } = await open({ [SAVE]: failWith('stale', { hash: NEW }) });
    await press('notes.md');
    const view = await editor();
    type(view, 'mine ');
    await pressIn(view, saveKey);
    expect(panel().getByText('files.ask.changed')).toBeTruthy();

    daemon.answers[SAVE] = { hash: OLD };
    fireEvent.click(panel().getByRole('button', { name: 'files.ask.overwrite' }));
    await settle();
    expect(daemon.changes().at(-1)).toMatchObject({ body: { hash: NEW, text: expect.stringMatching(/^mine /) } });
    expect(panel().queryByText('files.ask.changed')).toBeNull();

    daemon.answers[SAVE] = failWith('stale', { hash: NEW });
    type(view, 'again ');
    await pressIn(view, saveKey);
    daemon.answers[FILE] = file({ text: 'theirs\n', hash: NEW });
    fireEvent.click(panel().getByRole('button', { name: 'files.ask.reload' }));
    await settle();
    expect((await editor()).state.doc.toString()).toBe('theirs\n');
    expect(panel().queryByText('files.unsaved')).toBeNull();
  });

  it('should keep what is not saved while another file or place is shown, and ask before it is closed', async () => {
    const { daemon } = await open();
    await press('notes.md');
    type(await editor(), 'mine ');
    daemon.answers[FILE] = file({ text: 'other' });
    await press('.env');
    fireEvent.click(panel().getByRole('radio', { name: 'sidePanel.workstation' }));
    await settle();
    fireEvent.click(panel().getByRole('radio', { name: 'sidePanel.files' }));
    await settle();
    const tabs = within(panel().getByRole('list', { name: 'files.tabs' }));
    fireEvent.click(tabs.getByTitle('notes.md'));
    await settle();
    expect((await editor()).state.doc.toString()).toMatch(/^mine const a/);

    fireEvent.click(tabs.getAllByRole('button', { name: 'files.close' })[0]!);
    expect(panel().getByText('files.ask.close')).toBeTruthy();
    fireEvent.click(panel().getByRole('button', { name: 'files.ask.discard' }));
    await settle();
    expect(tabs.queryByTitle('notes.md')).toBeNull();
    expect(daemon.changes()).toEqual([]);
  });

  it('should only be read where it cannot be changed', async () => {
    const { daemon } = await open({ [FILE]: file({ hash: null, readOnly: 'device' }) });
    await press('notes.md');
    const view = await editor();
    expect(view.state.readOnly).toBe(true);
    expect(panel().getByText('files.read_only.device')).toBeTruthy();
    expect(panel().queryByRole('button', { name: 'files.save' })).toBeNull();
    await pressIn(view, saveKey);
    expect(daemon.changes()).toEqual([]);
  });

  it('should say why there is no text, and that a file is gone', async () => {
    const { daemon } = await open({ [FILE]: file({ text: '', hidden: 'secret', hash: null }) });
    await press('.env');
    expect(panel().getByText('files.hidden.secret')).toBeTruthy();
    daemon.answers[FILE] = failWith('not_found');
    fireEvent(window, new Event('focus'));
    await settle();
    expect(panel().getByText('files.not_found')).toBeTruthy();
  });

  it('should go to where a name is defined, and ask when there are several', async () => {
    const symbol = vi.fn(({ url }: { url: URL }) => url.searchParams.get('name') && [{ path: 'src/app.ts', line: 2, kind: 'const', container: null }, { path: 'src/lib/util.ts', line: 1, kind: 'const', container: 'Util' }]);
    await open({ [SYMBOL]: symbol });
    await press('notes.md');
    const view = await editor();
    act(() => view.dispatch({ selection: { anchor: 7 } }));
    await pressIn(view, { key: 'F12', code: 'F12', keyCode: 123 } as KeyboardEventInit);
    expect(symbol.mock.calls[0]![0].url.searchParams.get('name')).toBe('a');
    fireEvent.click(panel().getByRole('button', { name: /src\/app\.ts:2/ }));
    await settle();
    expect(names()).toContain('src/app.ts');
  });

  it('should warn while an agent works in the same folder', async () => {
    await open({}, [task({ state: 'running', worktree: '/work/t1' })], '?task=t1', { sessions: [session({ taskId: 't1', runningTurn: { id: 'x1', startedAt: 1 } })] });
    expect(panel().getByText('files.of_task')).toBeTruthy();
    await press('notes.md');
    expect(panel().getByText('files.agent_here')).toBeTruthy();
  });
});
