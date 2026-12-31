/** The id of the rules' title, which an address names as `#rules`. */
export const RULES_ID = 'rules';

/** Brings the project rules into view and puts the focus there, so that a keyboard goes on from them. */
export const showRules = () => {
  const title = document.getElementById(RULES_ID);
  title?.scrollIntoView?.();
  title?.focus({ preventScroll: true });
};
