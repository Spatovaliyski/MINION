import { MAX_PICTURES } from '@orc/contracts';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { DraftsProvider, useCarryDraft } from 'hooks/useDraft';
import { usePictures } from 'hooks/usePictures';
import { pngFile } from '../../testing/pictures';

const addToast = vi.fn();
vi.mock('hooks/useToast', () => ({ useToast: () => ({ addToast }) }));

const wrapper = ({ children }: { children: React.ReactNode }) => <DraftsProvider>{children}</DraftsProvider>;
const setup = () => renderHook(() => usePictures('a'), { wrapper });
const paste = (files: File[], text = '') => ({ clipboardData: { files, getData: () => text }, preventDefault: vi.fn() }) as unknown as React.ClipboardEvent;
const drop = (files: File[]) => ({ dataTransfer: { files, types: files.length > 0 ? ['Files'] : ['text/plain'] }, preventDefault: vi.fn() }) as unknown as React.DragEvent;

describe('usePictures', () => {
  beforeEach(() => addToast.mockReset());

  it('should attach what is picked, pasted or dropped, and take it off again', async () => {
    const { result } = setup();
    await act(() => result.current.add([pngFile()]));
    const pasted = paste([pngFile()]);
    act(() => result.current.target.onPaste(pasted));
    const dropped = drop([pngFile()]);
    act(() => result.current.target.onDrop(dropped));
    await waitFor(() => expect(result.current.pictures).toHaveLength(3));
    expect(pasted.preventDefault).toHaveBeenCalled();
    expect(dropped.preventDefault).toHaveBeenCalled();

    act(() => result.current.remove(result.current.pictures[0]!, result.current.pictures[1]!));
    expect(result.current.pictures).toHaveLength(1);
    expect(addToast).not.toHaveBeenCalled();
  });

  it('should attach copied files that come with their names as text, as from macOS', async () => {
    const { result } = setup();
    const copied = paste([pngFile('a.png'), pngFile('b.png')], 'a.png\rb.png');
    act(() => result.current.target.onPaste(copied));
    await waitFor(() => expect(result.current.pictures).toHaveLength(2));
    expect(copied.preventDefault).toHaveBeenCalled();
  });

  it('should leave pasted and dragged text alone', () => {
    const { result } = setup();
    const withText = paste([pngFile()], 'Words from a document');
    const plain = drop([]);
    act(() => {
      result.current.target.onPaste(withText);
      result.current.target.onDragOver(plain);
      result.current.target.onDrop(plain);
    });
    expect(withText.preventDefault).not.toHaveBeenCalled();
    expect(plain.preventDefault).not.toHaveBeenCalled();
    const files = drop([pngFile()]);
    result.current.target.onDragOver(files);
    expect(files.preventDefault).toHaveBeenCalled();
  });

  it('should say why it left one out', async () => {
    const { result } = setup();
    await act(() => result.current.add(Array.from({ length: MAX_PICTURES + 1 }, () => pngFile())));
    expect(result.current.pictures).toHaveLength(MAX_PICTURES);
    expect(addToast).toHaveBeenCalledWith({ kind: 'error', message: 'common.pictures.problem.count' });
  });

  it('should keep them with their draft, and move them with it', async () => {
    // One provider, and a new mount for each draft, as when the owner chooses another chat.
    function Chat({ draft }: { draft: string }) {
      const { pictures, add } = usePictures(draft);
      const carry = useCarryDraft();
      return (
        <>
          <output>{pictures.length}</output>
          <button type="button" onClick={() => void add([pngFile()])}>
            add
          </button>
          <button type="button" onClick={() => carry(draft, 'b')}>
            carry
          </button>
        </>
      );
    }
    const at = (draft: string) => (
      <DraftsProvider>
        <Chat key={draft} draft={draft} />
      </DraftsProvider>
    );
    const view = render(at('a'));
    const count = () => screen.getByRole('status').textContent;
    fireEvent.click(screen.getByRole('button', { name: 'add' }));
    await waitFor(() => expect(count()).toBe('1'));

    view.rerender(at('c'));
    expect(count()).toBe('0');
    view.rerender(at('a'));
    expect(count()).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: 'carry' }));
    view.rerender(at('b'));
    expect(count()).toBe('1');
    view.rerender(at('a'));
    expect(count()).toBe('0');
  });
});
