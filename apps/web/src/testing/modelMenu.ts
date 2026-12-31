import { fireEvent, screen } from '@testing-library/react';

/** What a choice of models offers first, without the older ones. */
export const modelsIn = (button: HTMLElement): (string | null)[] => {
  fireEvent.click(button);
  const names = screen.queryAllByRole('menuitemradio').map(({ textContent }) => textContent);
  fireEvent.click(button);
  return names;
};

/** Chooses one of them by its name, or by its place where several look the same. */
export const pickModel = (button: HTMLElement, which: string | number): void => {
  fireEvent.click(button);
  fireEvent.click(typeof which === 'string' ? screen.getByRole('menuitemradio', { name: which }) : screen.getAllByRole('menuitemradio')[which]!);
};
