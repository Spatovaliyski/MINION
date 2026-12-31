/**
 * For when the control that had the focus is gone or greyed out: it goes to what takes its place.
 * A focus that the user has put somewhere else stays there.
 */
export const focusIfLost = (target: HTMLElement | null): void => {
  const { activeElement, body } = document;
  if (!activeElement || activeElement === body || activeElement.matches(':disabled')) target?.focus();
};
