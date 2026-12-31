import { fireEvent, renderHook } from '@testing-library/react';
import { useFileDropGuard } from 'hooks/useFileDropGuard';

const carrying = (type: string) => ({ dataTransfer: { types: [type], dropEffect: 'copy' } });

describe('useFileDropGuard', () => {
  it('should refuse a file that nothing took, and leave text alone', () => {
    const { unmount } = renderHook(() => useFileDropGuard());
    const files = carrying('Files');

    // False: the browser's own way of opening the file is stopped.
    expect(fireEvent.dragOver(window, files)).toBe(false);
    expect(files.dataTransfer.dropEffect).toBe('none');
    expect(fireEvent.drop(window, carrying('Files'))).toBe(false);
    expect(fireEvent.dragOver(window, carrying('text/plain'))).toBe(true);

    unmount();
    expect(fireEvent.drop(window, carrying('Files'))).toBe(true);
  });

  it('should leave a file to the place that takes it', () => {
    renderHook(() => useFileDropGuard());
    const target = document.body.appendChild(document.createElement('div'));
    target.addEventListener('dragover', event => event.preventDefault());
    const files = carrying('Files');

    fireEvent.dragOver(target, files);

    expect(files.dataTransfer.dropEffect).toBe('copy');
    target.remove();
  });
});
