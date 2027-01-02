import { fireEvent, renderHook } from '@testing-library/react';
import { useDroppedFiles } from 'hooks/useDroppedFiles';
import { useFileDropGuard } from 'hooks/useFileDropGuard';
import { pngFile } from '../../testing/pictures';

const carrying = (files: File[], type = 'Files') => ({ dataTransfer: { types: [type], files, dropEffect: 'copy' } });

describe('useDroppedFiles', () => {
  afterEach(() => document.body.replaceChildren());

  it('should take files from anywhere on the page, and say while they are dragged over it', () => {
    const onFiles = vi.fn();
    const { result } = renderHook(() => {
      useFileDropGuard();
      return useDroppedFiles(onFiles);
    });
    const beside = document.body.appendChild(document.createElement('div'));
    const over = carrying([]);

    fireEvent.dragOver(beside, over);
    expect(result.current).toBe(true);
    // The guard leaves them alone, or the pointer would say that nothing takes them.
    expect(over.dataTransfer.dropEffect).toBe('copy');
    fireEvent.dragLeave(beside);
    expect(result.current).toBe(false);

    const file = pngFile();
    fireEvent.dragOver(beside, carrying([]));
    fireEvent.drop(beside, carrying([file]));
    expect(onFiles).toHaveBeenCalledExactlyOnceWith([file]);
    expect(result.current).toBe(false);
  });

  it('should leave alone what another place took, what belongs to a dialog, and text', () => {
    const onFiles = vi.fn();
    const { result } = renderHook(() => useDroppedFiles(onFiles));
    const form = document.body.appendChild(document.createElement('form'));
    form.addEventListener('drop', event => event.preventDefault());
    const dialog = document.body.appendChild(document.createElement('dialog'));

    fireEvent.drop(form, carrying([pngFile()]));
    fireEvent.dragOver(dialog, carrying([]));
    expect(result.current).toBe(false);
    fireEvent.drop(dialog, carrying([pngFile()]));
    fireEvent.drop(document.body, carrying([], 'text/plain'));
    expect(onFiles).not.toHaveBeenCalled();
  });
});
