import { EditorView } from '@codemirror/view';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { clearDesks, deskOf } from 'utils/fileDesk';
import { openApp, settle } from '../../../testing/app';
import { overview, project, snapshot, task } from '../../../testing/fixtures';
import { installLayout } from '../../../testing/layout';

const SHA = 'a'.repeat(40);
const PATHS = ['notes.md', 'src/app.ts', 'src/lib/util.ts'];
const tree = (paths = PATHS) => ({ sha: SHA, source: 'folder', paths, changed: [], isCut: false, canChange: true });
const file = { sha: SHA, text: 'one\ntwo\nthree\n', isCut: false, hidden: null, hash: 'b'.repeat(64), readOnly: null };

const open = (path = '/projects/p1/board', answers = {}) =>
  openApp(path, {
    'GET /api/overview': overview({ projects: [project()], tasks: [task()] }),
    'GET /api/projects/p1/snapshot': snapshot({ tasks: [task()] }),
    'GET /api/projects/p1/files': tree(),
    'GET /api/projects/p1/file': file,
    ...answers,
  });
const KEY = { key: 'p', code: 'KeyP', ctrlKey: true };
/** False when the browser is kept from printing. */
const press = async (target: Element, init: KeyboardEventInit = KEY) => {
  let isLeft = true;
  act(() => {
    isLeft = target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, composed: true, cancelable: true, ...init }));
  });
  await settle();
  return isLeft;
};
const field = () => screen.queryByRole('combobox', { name: 'files.go.field' });
const options = () => within(screen.getByRole('dialog', { name: 'files.find' })).getAllByRole('option').map(option => option.title);
const type = async (value: string) => {
  fireEvent.change(field()!, { target: { value } });
  await settle();
};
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
const lineOf = ({ state }: EditorView) => state.doc.lineAt(state.selection.main.head).number;

beforeEach(() => {
  installLayout();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.execCommand = () => false;
  // As in a browser. React gives the focus back to where it was before a change, here to the field of the window that closes.
  const { focus } = HTMLElement.prototype;
  vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options) {
    if (!this.closest('[inert]')) focus.call(this, options);
  });
});
afterEach(() => {
  clearDesks();
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('GoToFile', () => {
  it('should open from the board and the message box, never print, and give the focus back', async () => {
    await open('/projects/p1');
    const box = screen.getByRole('textbox', { name: 'composer.label' });
    box.focus();
    expect(await press(box)).toBe(false);
    expect(document.activeElement).toBe(field());
    expect(options()).toEqual(PATHS);
    // Held down, it doesn't close again.
    expect(await press(field()!, { ...KEY, repeat: true })).toBe(false);
    expect(field()).toBeTruthy();
    fireEvent(screen.getByRole('dialog', { name: 'files.find' }), new Event('cancel', { cancelable: true }));
    await settle();
    expect(field()).toBeNull();
    expect(document.activeElement).toBe(box);
  });

  it('should open with Cmd+P on a Mac, where Ctrl+P is a key of the field', async () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    await open();
    expect(await press(document.body)).toBe(true);
    expect(field()).toBeNull();
    expect(await press(document.body, { key: 'p', code: 'KeyP', metaKey: true })).toBe(false);
    expect(field()).toBeTruthy();
  });

  it('should open the file at the line, and the next time from the editor, with what was open at the top', async () => {
    await open();
    await press(document.body);
    await type('util:2');
    expect(options()).toEqual(['src/lib/util.ts']);
    fireEvent.keyDown(field()!, { key: 'Enter' });
    await settle();
    expect(field()).toBeNull();
    const view = await editor();
    await waitFor(() => expect(lineOf(view)).toBe(2));
    expect(view.root.activeElement).toBe(view.contentDOM);

    expect(await press(view.contentDOM)).toBe(false);
    expect(options()).toEqual(['src/lib/util.ts', 'notes.md', 'src/app.ts']);
    fireEvent(screen.getByRole('dialog', { name: 'files.find' }), new Event('cancel', { cancelable: true }));
    await settle();
    expect(view.root.activeElement).toBe(view.contentDOM);
  });

  it('should stay away while another window is open, without printing', async () => {
    await open();
    await press(document.body, { key: '?' });
    expect(await press(document.body)).toBe(false);
    expect(field()).toBeNull();
  });

  it('should not print outside of a project', async () => {
    await open('/settings');
    expect(await press(document.body)).toBe(false);
    expect(field()).toBeNull();
  });

  it('should find what was typed last with Enter, in a project with 20,000 files', async () => {
    const many = Array.from({ length: 20_000 }, (_, index) => `packages/part-${index % 200}/src/components/File${index}.tsx`);
    await open(undefined, { 'GET /api/projects/p1/files': tree(many) });
    await press(document.body);
    for (const text of ['f', 'fi', 'file1999', 'file19998']) fireEvent.change(field()!, { target: { value: text } });
    fireEvent.keyDown(field()!, { key: 'Enter' });
    await settle();
    expect(deskOf('p1', null).read().shown).toBe('packages/part-198/src/components/File19998.tsx');
  });

  it('should bring the search in all files to the front, with the focus in its field', async () => {
    await open();
    expect(await press(document.body, { key: 'F', code: 'KeyF', ctrlKey: true, shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'files.search.field' }));
  });
});
