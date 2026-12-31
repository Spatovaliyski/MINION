import { act, fireEvent, screen } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { approval, event, overview, question, role, snapshot, task } from '../../../testing/fixtures';

afterEach(() => {
  vi.unstubAllGlobals();
});

const press = async (key: string, init: KeyboardEventInit = {}, target: Element | Window = document.body) => {
  act(() => void fireEvent.keyDown(target, { key, ...init }));
  await settle();
};

const open = (path = '/projects/p1/board') => {
  const tasks = [task({ title: 'Build the cart', state: 'ready' })];
  const approvals = [approval()];
  return openApp(path, {
    'GET /api/overview': overview({ tasks, approvals }),
    'GET /api/projects/p1/snapshot': snapshot({ tasks, approvals, roles: [role({ name: 'designer', title: 'Designer' })] }),
  });
};

const field = () => screen.queryByRole('combobox', { name: 'commands.field' });
const options = () => screen.getAllByRole('option').map(option => option.textContent);
const type = (value: string) => fireEvent.change(field()!, { target: { value } });

describe('Shortcuts', () => {
  it('should find a role and a task, and open what is chosen with the arrows and Enter', async () => {
    const { router } = await open();
    await press('k', { ctrlKey: true });

    type('design');
    expect(options()).toEqual(['Designercommands.role']);
    type('build the');
    expect(options()).toEqual(['Build the cartcommands.task']);
    await press('Enter', {}, field()!);

    expect(router.state.location.search).toBe('?task=t1');
    expect(field()).toBeNull();
  });

  it('should open the form for a new task on the board that is on screen', async () => {
    await open();
    await press('k', { ctrlKey: true });

    type('commands.new_task');
    await press('Enter', {}, field()!);

    expect(screen.getByRole('dialog', { name: 'board.new.title' })).toBeTruthy();
  });

  it('should go to the next thing that needs the owner, with the focus on the card and on no button', async () => {
    const { router } = await open();
    await press('n');

    expect(router.state.location.pathname).toBe('/projects/p1');
    expect(document.activeElement?.tagName).toBe('LI');
  });

  it('should keep the chosen entry when another one comes above it', async () => {
    const app = await openApp('/projects/p1/board');
    await press('k', { ctrlKey: true });
    await press('ArrowDown', {}, field()!);
    const chosen = screen.getByRole('option', { selected: true }).textContent;

    act(() => app.daemon.sendEvents(event(11, 'question.created', { question: question({ taskIds: [] }) })));
    await settle();

    expect(options()[0]).toContain('commands.next');
    expect(screen.getByRole('option', { selected: true }).textContent).toBe(chosen);
  });

  it('should keep a held Ctrl+K from the browser, without closing the search', async () => {
    await open();
    await press('k', { ctrlKey: true });

    // False when the default was prevented.
    expect(fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true, repeat: true })).toBe(false);
    expect(field()).toBeTruthy();
  });

  it('should say that nothing matches in a region that was there before', async () => {
    await open();
    await press('k', { ctrlKey: true });
    const status = screen.getByRole('dialog').querySelector('[role="status"]')!;
    expect(status.textContent).toBe('');

    type('zzzz');

    expect(status.textContent).toBe('commands.none');
  });

  it('should leave single keys to a field and to an open dialog', async () => {
    const { router } = await open('/projects/p1');
    await press('n', {}, screen.getByRole('textbox', { name: 'composer.label' }));
    expect(router.state.location.search).toBe('');
    expect(screen.queryByRole('dialog')).toBeNull();

    await press('?');
    expect(screen.getByRole('dialog', { name: 'shortcuts.title' })).toBeTruthy();
    await press('n');
    await press('k', { ctrlKey: true });
    expect(router.state.location.pathname).toBe('/projects/p1');
    expect(field()).toBeNull();
  });

  it('should show the keys from the side bar too', async () => {
    await open();

    fireEvent.click(screen.getByRole('button', { name: 'shortcuts.title' }));

    expect(screen.getByRole('dialog', { name: 'shortcuts.title' })).toBeTruthy();
  });
});
