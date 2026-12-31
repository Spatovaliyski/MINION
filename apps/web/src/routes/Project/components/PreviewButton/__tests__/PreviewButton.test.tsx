import { fireEvent, render, screen } from '@testing-library/react';
import { PreviewButton } from '..';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PreviewButton', () => {
  it('should not exist outside the desktop app', () => {
    const { container } = render(<PreviewButton projectId="p1" to="lead" />);
    expect(container.innerHTML).toBe('');
  });

  it('should open the preview for this message box', () => {
    const openPreview = vi.fn(async () => {});
    vi.stubGlobal('minionDesktop', { openPreview, onMark: vi.fn() });
    render(<PreviewButton projectId="p1" to="role:designer" />);

    fireEvent.click(screen.getByRole('button', { name: 'composer.mark_spot' }));
    expect(openPreview).toHaveBeenCalledWith('p1', 'role:designer');
  });
});
