import { act, fireEvent, render, screen } from '@testing-library/react';
import * as React from 'react';
import { ToastProvider } from 'components/Toaster';
import { useToast } from 'hooks/useToast';

function Sender({ message = 'saved', kind = 'success' as const }) {
  const { addToast } = useToast();
  return <button onClick={() => addToast({ kind, message })}>send</button>;
}

const setup = () => {
  render(
    <ToastProvider>
      <Sender />
    </ToastProvider>,
  );
  return { send: () => fireEvent.click(screen.getByText('send')) };
};

describe('useToast', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('should show a message once however often it is repeated, then remove it', () => {
    const { send } = setup();

    send();
    send();

    expect(screen.getAllByText('saved')).toHaveLength(1);
    act(() => void vi.advanceTimersByTime(10_000));
    expect(screen.queryByText('saved')).toBeNull();
  });

  it('should let the user dismiss a message', () => {
    const { send } = setup();
    send();

    fireEvent.click(screen.getByRole('button', { name: 'common.dismiss' }));

    expect(screen.queryByText('saved')).toBeNull();
  });
});
