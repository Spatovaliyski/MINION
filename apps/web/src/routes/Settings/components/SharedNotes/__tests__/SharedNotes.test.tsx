import type { Note } from '@orc/contracts';
import { fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../../../testing/app';
import { installDialog } from '../../../../../testing/dialog';
import { note as anyNote } from '../../../../../testing/fixtures';

const note = (o: Partial<Note> = {}) => anyNote({ projectId: null, ...o });
const proposal = note({ id: 'n3', text: 'Use tabs.', author: { by: 'agent', role: 'Developer', projectId: 'p1', taskId: null }, approved: false });

const open = (notes: Note[], answers = {}) => openApp('/settings/notes', { 'GET /api/notes': { notes }, ...answers });
const click = async (element: HTMLElement) => {
  fireEvent.click(element);
  await settle();
};
const region = (name: string) => within(screen.getByRole('region', { name }));

beforeAll(installDialog);
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Notes for all projects', () => {
  it('should add a note for all projects', async () => {
    const { daemon } = await open([], { 'POST /api/notes': note() });
    expect(screen.getByText('memory.empty_all')).toBeTruthy();

    await click(screen.getByRole('button', { name: 'memory.add' }));
    fireEvent.change(screen.getByLabelText('memory.note_text'), { target: { value: 'Be brief.' } });
    await click(screen.getByRole('button', { name: 'memory.save_note' }));

    expect(daemon.changes()).toEqual([{ call: 'POST /api/notes', body: { projectId: null, text: 'Be brief.', pinned: false } }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('should approve what an agent proposes', async () => {
    const { daemon } = await open([note({ text: 'Answer in English.' }), proposal], { 'PATCH /api/notes/n3': proposal });

    expect(region('memory.approved').getByText('Answer in English.')).toBeTruthy();
    await click(region('memory.waiting').getByRole('button', { name: 'memory.approve' }));

    expect(daemon.changes()).toMatchObject([{ call: 'PATCH /api/notes/n3', body: { approved: true } }]);
  });

  it('should ask before declining a proposal, which can’t be undone', async () => {
    const { daemon } = await open([proposal], { 'DELETE /api/notes/n3': { ok: true } });

    await click(screen.getByRole('button', { name: 'memory.decline' }));
    expect(daemon.changes()).toEqual([]);
    await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'memory.decline' }));

    expect(daemon.changes()).toMatchObject([{ call: 'DELETE /api/notes/n3' }]);
    expect(screen.queryByRole('button', { name: 'memory.undo' })).toBeNull();
  });
});
