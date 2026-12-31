/** <What question this answers, and any unit/edge assumption.> */
export const __name__ = (value: number): string => {
  if (value <= 0) return 'none';
  if (value < 10) return 'few';
  return 'many';
};

// Configuration as data, with a line saying why each default exists.
export const __NAME___DEFAULTS = {
  pageSize: 25,
} as const;
