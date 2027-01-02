import { notesTask, type BrainStatus, type Note } from '@orc/contracts';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { failWith } from '../../../testing/daemon';
import { installDialog } from '../../../testing/dialog';
import { event, role, snapshot, T0, task } from '../../../testing/fixtures';
import { setViewport } from '../../../testing/viewport';

const note = (o: Partial<Note> = {}): Note => ({
  id: 'n1',
  projectId: 'p1',
  text: 'Tests run with npm test.',
  author: { by: 'owner' },
  pinned: false,
  approved: true,
  createdAt: T0,
  updatedAt: T0,
  files: [],
  isOutdated: false,
  usedAt: T0,
  retiredAt: null,
  ...o,
});
const agent: Note['author'] = { by: 'agent', role: 'Developer', projectId: 'p1', taskId: 't1' };
const proposal = note({ id: 'n3', projectId: null, text: 'Use tabs.', author: agent, approved: false });
const detail = { task: task(), sessions: [{ id: 's7', createdAt: T0 }] };

const open = async (notes: Note[], answers = {}) =>
  openApp('/projects/p1/memory', { 'GET /api/notes': { notes }, 'GET /api/tasks/t1': detail, ...answers });

const click = async (element: HTMLElement) => {
  fireEvent.click(element);
  await settle();
};
const write = (text: string) => fireEvent.change(screen.getByLabelText('memory.note_text'), { target: { value: text } });

beforeAll(installDialog);
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Memory', () => {
  it('should keep retired notes apart and bring one back', async () => {
    const { daemon } = await open([note(), note({ id: 'n2', text: 'Old port.', author: agent, retiredAt: T0, isOutdated: true })], { 'PATCH /api/notes/n2': note({ id: 'n2' }) });
    const retired = screen.getByRole('region', { name: 'memory.retired' });
    within(retired).getByText('Old port.');
    within(retired).getByText('memory.outdated');
    expect(within(retired).queryByText('Tests run with npm test.')).toBeNull();
    await click(within(retired).getByRole('button', { name: 'memory.bring_back' }));
    expect(daemon.changes()).toEqual([{ call: 'PATCH /api/notes/n2', body: { retired: false } }]);
  });

  it('should say who wrote each note, with a link to the task', async () => {
    await open([note(), note({ id: 'n2', text: 'Port 0 in tests.', author: agent })]);

    expect(screen.getByText('memory.by_you')).toBeTruthy();
    expect(screen.getByText('Developer')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Build the login form' }).getAttribute('href')).toBe('/projects/p1/sessions/s7');
    expect(screen.getByRole('link', { name: 'memory.rules_link' }).getAttribute('href')).toBe('/projects/p1/team#rules');
  });

  it('should show only the notes of this project, and say where the others are', async () => {
    await open([note(), note({ id: 'n2', projectId: null, text: 'Answer in English.' }), proposal]);

    expect(screen.getByText('Tests run with npm test.')).toBeTruthy();
    expect(within(screen.getByRole('main')).queryByText('Answer in English.')).toBeNull();
    expect(within(screen.getByRole('main')).queryByText('Use tabs.')).toBeNull();
    expect(screen.getByRole('link', { name: 'memory.shared.open' }).getAttribute('href')).toBe('/settings/notes');
  });

  it('should offer a search once there are many notes', async () => {
    const { daemon } = await open(['One', 'Two', 'Three', 'Four', 'Five'].map(text => note({ id: text, text })));
    expect(screen.queryByLabelText('memory.search')).toBeNull();
    act(() => daemon.sendEvents(event(11, 'note.saved', { note: note({ id: 'Six', text: 'Six' }) })));
    await settle();

    fireEvent.change(screen.getByLabelText('memory.search'), { target: { value: 'FOUR' } });
    expect(screen.getByText('Four')).toBeTruthy();
    expect(screen.queryByText('Five')).toBeNull();
    fireEvent.change(screen.getByLabelText('memory.search'), { target: { value: 'seven' } });
    expect(screen.getByText('memory.no_match')).toBeTruthy();
  });

  it('should add a note to this project', async () => {
    const { daemon } = await open([], { 'POST /api/notes': note() });
    expect(screen.getByText('memory.empty_project')).toBeTruthy();

    write('Be brief.');
    await click(screen.getByRole('button', { name: 'memory.save_note' }));

    expect(daemon.changes()).toEqual([{ call: 'POST /api/notes', body: { projectId: 'p1', text: 'Be brief.', pinned: false } }]);
  });

  it('should edit and pin', async () => {
    const { daemon } = await open([note()], { 'PATCH /api/notes/n1': note() });

    await click(screen.getByRole('button', { name: 'memory.pin' }));
    await click(screen.getByRole('button', { name: 'memory.edit' }));
    fireEvent.change(screen.getByDisplayValue('Tests run with npm test.'), { target: { value: 'npm test' } });
    await click(screen.getByRole('button', { name: 'memory.save' }));

    expect(daemon.changes().map(change => change.body)).toEqual([{ pinned: true }, { text: 'npm test' }]);
  });

  it('should delete an own note at once and bring it back', async () => {
    const { daemon } = await open([note({ pinned: true })], { 'DELETE /api/notes/n1': { ok: true }, 'POST /api/notes': note() });

    await click(screen.getByRole('button', { name: 'memory.delete' }));
    act(() => daemon.sendEvents(event(11, 'note.deleted', { noteId: 'n1' })));
    await settle();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'memory.undo' }));
    await click(screen.getByRole('button', { name: 'memory.undo' }));

    expect(daemon.changes().at(-1)).toEqual({ call: 'POST /api/notes', body: { projectId: 'p1', text: 'Tests run with npm test.', pinned: true } });
    expect(screen.queryByText('memory.deleted')).toBeNull();
  });

  it('should open the form on a phone also when the notes could not be read', async () => {
    setViewport(375);
    await open([], { 'GET /api/notes': failWith('internal') });
    expect(screen.getByRole('alert').textContent).toBe('memory.failed');

    await click(screen.getByRole('button', { name: 'memory.add' }));

    expect(within(screen.getByRole('dialog')).getByLabelText('memory.note_text')).toBeTruthy();
  });

  it('should open the form from the top bar on a phone, and close it once saved', async () => {
    setViewport(375);
    const { daemon } = await open([], { 'POST /api/notes': note() });
    expect(screen.queryByLabelText('memory.note_text')).toBeNull();

    await click(screen.getByRole('button', { name: 'memory.add' }));
    write('Be brief.');
    await click(screen.getByRole('button', { name: 'memory.save_note' }));

    expect(daemon.changes()).toMatchObject([{ call: 'POST /api/notes', body: { projectId: 'p1' } }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  describe('choosing notes for the manual', () => {
    const choose = () => screen.getByRole('button', { name: 'memory.manual.choose' });
    const openWith = (notes: Note[], manual: BrainStatus['manual'] = 'missing') =>
      open(notes, {
        'GET /api/projects/p1/snapshot': snapshot({ roles: [role(), role({ name: 'developer', title: 'Developer', access: 'write' })], brain: { ...snapshot().brain, manual } }),
      });

    it('should open one task with the ticked notes, and start nothing', async () => {
      const { daemon } = await openWith([note(), note({ id: 'n2', text: 'Port 0 in tests.' }), note({ id: 'n4', text: 'Prices are in cents.' })]);
      await click(choose());
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'memory.manual.write_none' }).disabled).toBe(true);
      expect(screen.queryByRole('button', { name: 'memory.delete' })).toBeNull();

      await click(screen.getByRole('checkbox', { name: 'Port 0 in tests.' }));
      await click(screen.getByRole('checkbox', { name: 'Prices are in cents.' }));
      await click(screen.getByRole('button', { name: 'memory.manual.write' }));

      const brief = within(screen.getByRole('dialog')).getByLabelText<HTMLTextAreaElement>('board.new.brief');
      expect(brief.value).toBe(notesTask(['Port 0 in tests.', 'Prices are in cents.']).brief);
      expect(daemon.changes()).toEqual([]);
    });

    it('should give the buttons and the focus back on Cancel', async () => {
      await openWith([note()]);
      await click(choose());
      await click(screen.getByRole('button', { name: 'memory.cancel' }));

      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(document.activeElement).toBe(choose());
    });

    it('should refuse more than fits into one task', async () => {
      const long = Array.from({ length: 10 }, (_, i) => note({ id: `n${i}`, text: `${i}${'x'.repeat(1999)}` }));
      await openWith(long);
      await click(choose());
      for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box);

      expect(screen.getByText('memory.manual.too_long')).toBeTruthy();
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'memory.manual.write' }).disabled).toBe(true);
    });

    it('should not be offered without notes or without code', async () => {
      const { unmount } = await openWith([note()], 'no_code');
      expect(screen.queryByRole('button', { name: 'memory.manual.choose' })).toBeNull();
      unmount();
      await openWith([]);
      expect(screen.queryByRole('button', { name: 'memory.manual.choose' })).toBeNull();
    });
  });
});
