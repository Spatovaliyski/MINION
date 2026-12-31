import { fireEvent, render, screen } from '@testing-library/react';
import { HomePairing } from '../components/HomePairing';

const setup = () => {
  const onCode = vi.fn();
  render(<HomePairing onCode={onCode} />);
  const type = (value: string) => {
    fireEvent.change(screen.getByLabelText('homeNetwork.pair.code'), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'homeNetwork.pair.submit' }));
  };
  return { onCode, type };
};

describe('HomePairing', () => {
  it('should offer the certificate', () => {
    setup();
    expect(screen.getByRole('link').getAttribute('href')).toBe('/minion.cer');
  });

  it('should pass on a code as people type it', () => {
    const { onCode, type } = setup();
    type('abcd 2345');
    expect(onCode).toHaveBeenCalledExactlyOnceWith('ABCD-2345');
  });

  it('should say when it cannot be a code, and send nothing', () => {
    const { onCode, type } = setup();
    type('hello');
    expect(screen.getByText('homeNetwork.pair.code_invalid')).toBeTruthy();
    expect(onCode).not.toHaveBeenCalled();
  });
});
