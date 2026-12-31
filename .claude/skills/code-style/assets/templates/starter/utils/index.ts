/** True when every value is present: not null, undefined or an empty string. */
export const isDefined = (...values: unknown[]) =>
  values.every(v => v !== null && v !== undefined && String(v) !== '');
