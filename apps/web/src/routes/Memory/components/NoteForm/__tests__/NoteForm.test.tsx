import { act, fireEvent, render, screen } from '@testing-library/react';
import { NoteForm } from '..';

const show = (saved = true, projectId: string | null = 'p1') => {
  const onCreate = vi.fn(async () => saved);
  const onSaved = vi.fn();
  render(<NoteForm projectId={projectId} busy={false} onCreate={onCreate} onSaved={onSaved} />);
  return { onCreate, onSaved };
};
const field = () => screen.getByLabelText<HTMLTextAreaElement>('memory.note_text');
const save = () => screen.getByRole<HTMLButtonElement>('button', { name: 'memory.save_note' });
const submit = () => act(async () => void fireEvent.click(save()));

describe('NoteForm', () => {
  it('should save a note of this project, and start over', async () => {
    const { onCreate, onSaved } = show();
    expect(save().disabled).toBe(true);

    fireEvent.change(field(), { target: { value: 'Use pnpm.' } });
    fireEvent.click(screen.getByRole('switch', { name: 'memory.pinned' }));
    await submit();

    expect(onCreate).toHaveBeenCalledWith({ projectId: 'p1', text: 'Use pnpm.', pinned: true });
    expect(field().value).toBe('');
    expect(screen.getByRole<HTMLInputElement>('switch').checked).toBe(false);
    expect(onSaved).toHaveBeenCalled();
  });

  it('should save for all projects where it belongs to none', async () => {
    const { onCreate } = show(true, null);

    fireEvent.change(field(), { target: { value: 'Be brief.' } });
    await submit();

    expect(onCreate).toHaveBeenCalledWith({ projectId: null, text: 'Be brief.', pinned: false });
  });

  it('should keep the words when saving failed', async () => {
    const { onSaved } = show(false);

    fireEvent.change(field(), { target: { value: 'Be brief.' } });
    await submit();

    expect(field().value).toBe('Be brief.');
    expect(onSaved).not.toHaveBeenCalled();
  });
});
