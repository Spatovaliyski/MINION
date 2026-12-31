import { fireEvent, render, screen } from '@testing-library/react';
import { PictureThumbnails } from 'components/PictureThumbnails';

const pictures = [
  { id: 'a', src: '/api/pictures/a' },
  { id: 'b', src: '/api/pictures/b' },
];

describe('PictureThumbnails', () => {
  it('should show one large and close it again', () => {
    render(<PictureThumbnails pictures={pictures} />);
    expect(screen.getAllByRole('img').map(img => img.getAttribute('src'))).toEqual(['/api/pictures/a', '/api/pictures/b']);
    expect(screen.queryByRole('button', { name: 'common.pictures.remove' })).toBeNull();

    fireEvent.click(screen.getAllByRole('button')[1]!);
    expect(screen.getByRole('img', { name: 'common.pictures.title' }).getAttribute('src')).toBe('/api/pictures/b');
    fireEvent.click(screen.getByRole('button', { name: 'common.close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('should take one off where that is possible', () => {
    const onRemove = vi.fn();
    render(<PictureThumbnails pictures={pictures} onRemove={onRemove} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'common.pictures.remove' })[0]!);
    expect(onRemove).toHaveBeenCalledWith('a');
  });

  it('should take out one that is gone, also while it is shown large', () => {
    render(<PictureThumbnails pictures={pictures.map(picture => ({ ...picture, name: `${picture.id}.png` }))} hidesMissing />);

    fireEvent.error(screen.getByRole('img', { name: 'a.png' }));
    expect(screen.getAllByRole('img').map(img => img.getAttribute('src'))).toEqual(['/api/pictures/b']);

    fireEvent.click(screen.getByRole('button', { name: 'b.png' }));
    fireEvent.error(screen.getAllByRole('img', { name: 'b.png' }).at(-1)!);
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('should be nothing without pictures', () => {
    const { container } = render(<PictureThumbnails pictures={[]} />);
    expect(container.innerHTML).toBe('');
  });
});
