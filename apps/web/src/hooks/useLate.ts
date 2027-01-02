import * as React from 'react';

/** Less than this looks like at once, and a sign for it would only flash. */
export const LATE_MS = 500;

/** True once something has gone on for about half a second. `what` names it: another one starts anew, and null is nothing. */
export const useLate = (what: string | null): boolean => {
  const [late, setLate] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (what === null) return;
    const timer = setTimeout(() => setLate(what), LATE_MS);
    return () => {
      clearTimeout(timer);
      setLate(null);
    };
  }, [what]);
  return what !== null && late === what;
};
