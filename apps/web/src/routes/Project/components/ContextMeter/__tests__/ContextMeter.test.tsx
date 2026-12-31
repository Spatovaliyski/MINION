import { render, screen } from '@testing-library/react';
import { ContextMeter } from '..';

// With its number, so that the share that is shown can be told apart.
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, values?: { pct?: number }) => (values?.pct === undefined ? key : `${key} ${values.pct}`) }) }));

const show = (context: ContextMeter.Props['context']) => render(<ContextMeter context={context} provider="codex" />);

describe('ContextMeter', () => {
  it('should show how much of the room is used', () => {
    show({ used: 84_999, window: 200_000 });

    expect(screen.getByText('session.context.full 42')).toBeTruthy();
  });

  it('should not go past full', () => {
    show({ used: 300_000, window: 200_000 });

    expect(screen.getByText('session.context.full 100')).toBeTruthy();
  });

  it.each([
    ['the room', { used: 1000, window: null }, 'session.context.no_window'],
    ['anything', { used: null, window: null }, 'session.context.unreported'],
  ])('should say so instead of guessing when the provider did not report %s', (_what, context, text) => {
    show(context);

    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText(/session\.context\.full/)).toBeNull();
  });
});
