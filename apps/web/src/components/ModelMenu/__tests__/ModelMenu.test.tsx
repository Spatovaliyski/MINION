import { fireEvent, render, screen } from '@testing-library/react';
import { ModelMenu } from '..';

const setup = (value = 'opus', older = [{ value: 'opus-old', label: 'Opus 5.5' }]) => {
  const onChange = vi.fn();
  render(
    <ModelMenu
      label="Model"
      name="Model of Work"
      hint="For hard work."
      value={value}
      options={[
        { value: '', label: 'Usual model (Opus 5.6)', chosenLabel: 'Usual model' },
        { value: 'opus', label: 'Opus 5.6' },
      ]}
      older={older}
      onChange={onChange}
    />,
  );
  return { onChange, button: screen.getByLabelText('Model') };
};

describe('ModelMenu', () => {
  it('should say what is chosen, in the short words where there are some', () => {
    const { button } = setup('');

    expect(button.textContent).toBe('Usual model');
    expect(button.getAttribute('aria-label')).toBe('Model of Work: Usual model');
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toBe('For hard work.');
  });

  it('should keep older models in a list of their own', () => {
    const { button, onChange } = setup();
    fireEvent.click(button);
    expect(screen.getAllByRole('menuitemradio').map(({ textContent }) => textContent)).toEqual(['Usual model (Opus 5.6)', 'Opus 5.6']);

    fireEvent.click(screen.getByRole('menuitem', { name: 'models.older' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Opus 5.5' }));

    expect(onChange).toHaveBeenCalledExactlyOnceWith('opus-old');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('should show an older model that is chosen beside the way to it', () => {
    const { button } = setup('opus-old');

    expect(button.textContent).toBe('Opus 5.5');
    fireEvent.click(button);
    expect(screen.getByRole('menuitem', { name: /models\.older/ }).textContent).toContain('Opus 5.5');
  });

  it('should offer no second list without older models, and report no choice that changes nothing', () => {
    const { button, onChange } = setup('opus', []);
    fireEvent.click(button);
    expect(screen.queryByRole('menuitem')).toBeNull();

    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Opus 5.6' }));

    expect(onChange).not.toHaveBeenCalled();
  });
});
