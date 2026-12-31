import { fireEvent, render, screen } from '@testing-library/react';
import { SaveBar } from '..';

const show = (o: Partial<SaveBar.Props> = {}) => {
  const onDiscard = vi.fn();
  const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
  render(
    <>
      <form id="settings" onSubmit={onSubmit} />
      <SaveBar fields={['Name']} formId="settings" isValid busy={false} onDiscard={onDiscard} {...o} />
    </>,
  );
  return { onDiscard, onSubmit };
};
const button = (name: string) => screen.queryByRole<HTMLButtonElement>('button', { name });

describe('SaveBar', () => {
  it('should say what changed, and submit the form or discard', () => {
    const { onDiscard, onSubmit } = show();
    expect(screen.getByRole('status').textContent).toBe('projectSettings.unsaved.changed');

    fireEvent.click(button('projectSettings.save')!);
    fireEvent.click(button('projectSettings.unsaved.discard')!);

    expect(onSubmit).toHaveBeenCalled();
    expect(onDiscard).toHaveBeenCalled();
  });

  it('should not save what is invalid', () => {
    show({ isValid: false });
    expect(button('projectSettings.save')!.disabled).toBe(true);
  });

  it('should offer nothing while nothing changed', () => {
    show({ fields: [] });
    expect(screen.getByRole('status').textContent).toBe('');
    expect(button('projectSettings.save')).toBeNull();
  });
});
