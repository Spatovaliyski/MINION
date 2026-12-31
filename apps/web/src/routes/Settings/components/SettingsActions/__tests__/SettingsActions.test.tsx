import { render, screen } from '@testing-library/react';
import { SettingsActions, SettingsSlot } from '..';

const show = (slot: HTMLElement | null) =>
  render(
    <SettingsSlot.Provider value={slot}>
      <SettingsActions>
        <button type="button">Add</button>
      </SettingsActions>
    </SettingsSlot.Provider>,
  );

describe('SettingsActions', () => {
  it('should put the buttons into the header', () => {
    const header = document.body.appendChild(document.createElement('div'));
    const { container } = show(header);

    expect(header.contains(screen.getByRole('button', { name: 'Add' }))).toBe(true);
    expect(container.childElementCount).toBe(0);
    header.remove();
  });

  it('should keep them in the section where the header has no room', () => {
    const { container } = show(null);

    expect(container.contains(screen.getByRole('button', { name: 'Add' }))).toBe(true);
  });
});
