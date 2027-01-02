import { SOCKET_CLOSE_UNAUTHORIZED, type TerminalOutput, type TerminalView } from '@orc/contracts';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ToastProvider } from 'components/Toaster';
import { TerminalPanel } from '..';
import { settle } from '../../../testing/app';
import { failWith, installDaemon, type Answers } from '../../../testing/daemon';

const LIST = 'GET /api/projects/p1/terminals';
const OPEN = 'POST /api/projects/p1/terminals';
const terminal = (o: Partial<TerminalView> = {}): TerminalView => ({ id: 't1', projectId: 'p1', taskId: null, shell: 'PowerShell', exitCode: null, ...o });

/** Unlike the one of the events it also takes something. */
class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 1;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  readonly url: string;
  readonly sent: unknown[] = [];
  constructor(url: URL) {
    this.url = url.pathname;
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
}
const last = () => FakeSocket.all.at(-1)!;
const receive = async (frame: TerminalOutput) => {
  act(() => last().onmessage?.({ data: JSON.stringify(frame) }));
  await settle();
};
const start = (data = '', o: Partial<TerminalView> = {}) => receive({ t: 'start', terminal: terminal(o), data });

const show = async (answers: Answers, taskId?: string) => {
  FakeSocket.all = [];
  const daemon = installDaemon(answers);
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  render(
    <ToastProvider>
      <TerminalPanel projectId="p1" taskId={taskId} />
    </ToastProvider>,
  );
  await settle();
  return daemon;
};
const field = () => screen.getByRole('textbox', { name: 'terminal.input' });
const screenText = () => screen.getByRole('group', { name: 'terminal.screen' }).textContent;
/** The screen is loaded when it is first needed. */
const shown = () => waitFor(() => expect(FakeSocket.all.length).toBeGreaterThan(0), { timeout: 10_000 });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('TerminalPanel', () => {
  it("should send a Mac's keys for the line, and leave its other Cmd keys to the browser", async () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    await show({ [LIST]: [terminal()] });
    await shown();
    await start('$ ');
    const before = last().sent.length;

    // False: the browser must not go back a page.
    expect(fireEvent.keyDown(field(), { key: 'ArrowLeft', metaKey: true })).toBe(false);
    expect(fireEvent.keyDown(field(), { key: 'Backspace', metaKey: true })).toBe(false);
    for (const key of ['c', 'v', 'r']) expect(fireEvent.keyDown(field(), { key, metaKey: true })).toBe(true);
    expect(fireEvent.keyDown(field(), { key: '@', code: 'KeyL', altKey: true })).toBe(true);

    expect(last().sent.slice(before)).toEqual([{ t: 'input', data: '\x01' }, { t: 'input', data: '\x15' }]);
  });

  it('should keep Ctrl+P for the shell', async () => {
    await show({ [LIST]: [terminal()] });
    await shown();
    await start('$ ');
    const ofPage = vi.fn();
    window.addEventListener('keydown', ofPage);
    fireEvent.keyDown(field(), { key: 'p', code: 'KeyP', ctrlKey: true });
    window.removeEventListener('keydown', ofPage);
    expect(ofPage).not.toHaveBeenCalled();
    expect(last().sent.at(-1)).toEqual({ t: 'input', data: '\x10' });
  });

  it('should open one only when asked, in the folder of the task, and type into it', async () => {
    const daemon = await show({ [LIST]: [], [OPEN]: terminal({ taskId: 'k1' }) }, 'k1');
    expect(daemon.changes()).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'terminal.open' }));
    await shown();
    expect(daemon.changes()[0]?.body).toMatchObject({ taskId: 'k1' });
    expect(last().url).toBe('/api/terminals/t1/socket');
    // The console waits for this answer before it shows anything.
    await start('\x1b[chello', { taskId: 'k1' });
    expect(screenText()).toContain('hello');
    expect(last().sent).toContainEqual({ t: 'input', data: '\x1b[?1;2c' });

    fireEvent.input(field(), { target: { value: 'ls' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(last().sent.slice(-2)).toEqual([{ t: 'input', data: 'ls' }, { t: 'input', data: '\r' }]);
    expect((field() as HTMLTextAreaElement).value).toBe('');
  });

  it('should connect again after a break without answering old questions', async () => {
    await show({ [LIST]: [terminal()] });
    await shown();
    await start('first\x1b[c');
    expect(last().sent).toEqual([]);

    act(() => last().onclose?.({ code: 1006 }));
    expect(screen.getByText('terminal.state.lost')).toBeTruthy();
    await waitFor(() => expect(FakeSocket.all).toHaveLength(2));
    await start('second');
    expect(screenText()!.trim()).toBe('second');
    expect(screen.queryByText('terminal.state.lost')).toBeNull();
  });

  it('should stay away when its access was taken', async () => {
    await show({ [LIST]: [terminal()] });
    await shown();
    act(() => last().onclose?.({ code: SOCKET_CLOSE_UNAUTHORIZED }));
    await settle(400);
    expect(screen.getByText('terminal.state.refused')).toBeTruthy();
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('should show the end, take no more keys and offer a new one', async () => {
    await show({ [LIST]: [terminal()], [OPEN]: terminal({ id: 't2' }) });
    await shown();
    await start('bye');
    await receive({ t: 'exit', exitCode: 1 });
    expect(screen.getByText('terminal.ended')).toBeTruthy();
    // Tab moves on again, instead of being sent.
    expect(fireEvent.keyDown(field(), { key: 'Tab' })).toBe(true);
    expect(last().sent).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'terminal.another' }));
    await waitFor(() => expect(last().url).toBe('/api/terminals/t2/socket'));
  });

  it('should go back to its tab with the key that leaves it', async () => {
    await show({ [LIST]: [terminal()] });
    await shown();
    await start();
    field().focus();
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true, shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'terminal.name' }));
    expect(last().sent).toEqual([]);
  });

  it('should close one, and show the other', async () => {
    const daemon = await show({ [LIST]: [terminal(), terminal({ id: 't2' })], 'DELETE /api/terminals/t2': { ok: true } });
    await shown();
    expect(last().url).toContain('t2');
    fireEvent.click(screen.getAllByRole('button', { name: 'terminal.close' })[1]!);
    await waitFor(() => expect(last().url).toContain('t1'));
    expect(daemon.changes().map(({ call }) => call)).toEqual(['DELETE /api/terminals/t2']);
  });

  it('should say why none could be opened', async () => {
    await show({ [LIST]: [], [OPEN]: failWith('conflict') });
    fireEvent.click(screen.getByRole('button', { name: 'terminal.open' }));
    await settle();
    expect(screen.getByText('terminal.too_many')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'terminal.open' })).toBeTruthy();
  });
});
