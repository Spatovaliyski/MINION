import { fireEvent, render, screen } from '@testing-library/react';
import { PictureButton } from 'components/PictureButton';
import { pngFile } from '../../../testing/pictures';

describe('PictureButton', () => {
  it.each([false, true])('should open the picker and hand over what was picked, labelled: %s', labelled => {
    const onPick = vi.fn();
    const { container } = render(<PictureButton onPick={onPick} labelled={labelled} />);
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const opened = vi.spyOn(input, 'click');

    fireEvent.click(screen.getByRole('button', { name: 'common.pictures.add' }));
    expect(opened).toHaveBeenCalled();
    expect(input.accept).toBe('image/png,image/jpeg,image/webp,image/gif,video/*');

    const file = pngFile();
    fireEvent.change(input, { target: { files: [file] } });
    expect(onPick).toHaveBeenCalledWith([file]);
  });
});
