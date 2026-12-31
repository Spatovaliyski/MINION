import { fireEvent, render, screen } from '@testing-library/react';
import * as React from 'react';
import { ContextMeter } from '..';

// With its number, so that the share that is shown can be told apart.
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, values?: { pct?: number }) => (values?.pct === undefined ? key : `${key} ${values.pct}`) }) }));

const show = (context: ContextMeter.Props['context']) =>
  render(
    <>
      <ContextMeter context={context} provider="codex" />
      <button>outside</button>
    </>,
  );
const meter = () => screen.getByRole('button', { name: /session\.context\.meter/ });

describe('ContextMeter', () => {
  it('should show how much of the room is used, and warn when it is nearly full', () => {
    const { rerender } = show({ used: 84_999, window: 200_000 });
    expect(meter().getAttribute('aria-label')).toBe('session.context.meter 42');
    expect(meter().classList).not.toContain('warn');

    rerender(<ContextMeter context={{ used: 300_000, window: 200_000 }} provider="codex" />);
    expect(meter().getAttribute('aria-label')).toBe('session.context.meter 100');
    expect(meter().classList).toContain('warn');
  });

  it('should open the panel with the focus in it, and close it with Escape', () => {
    show({ used: 1000, window: 2000 });

    fireEvent.click(meter());
    expect(meter().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('dialog', { name: 'session.context.name' }));

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(meter());
  });

  it.each([
    ['a press beside it', () => fireEvent.pointerDown(screen.getByText('outside'))],
    ['a second press on the meter', () => fireEvent.click(meter())],
    ['the focus moving on', () => screen.getByText('outside').focus()],
  ])('should close with %s', (_what, act) => {
    show({ used: 1000, window: 2000 });
    fireEvent.click(meter());
    fireEvent.pointerDown(screen.getByRole('dialog'));
    expect(screen.getByRole('dialog')).toBeTruthy();

    React.act(() => void act());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    ['the room', { used: 1000, window: null }, 'session.context.no_window'],
    ['anything', { used: null, window: null }, 'session.context.unreported'],
  ])('should say so instead of guessing when the provider did not report %s', (_what, context, text) => {
    show(context);

    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /session\.context/ })).toBeNull();
  });
});
