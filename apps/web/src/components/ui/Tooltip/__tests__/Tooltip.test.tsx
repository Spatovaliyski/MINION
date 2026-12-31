import { fireEvent, render, screen } from '@testing-library/react';
import { Tooltip } from '..';

const setup = () => {
  render(
    <Tooltip text="Stops the turn">
      <button>stop</button>
    </Tooltip>,
  );
  return screen.getByRole('button');
};

describe('Tooltip', () => {
  it('should describe its child and show on focus until Escape', () => {
    const button = setup();
    const tooltip = document.getElementById(button.getAttribute('aria-describedby')!)!;

    expect(tooltip.textContent).toBe('Stops the turn');
    expect(tooltip.hidden).toBe(true);
    fireEvent.focus(button);
    expect(tooltip.hidden).toBe(false);
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(tooltip.hidden).toBe(true);
  });
});
