/** A network is often back within seconds of a sign-in. A computer that is switched off may take hours. */
const FIRST_MS = 5000;
const MAX_MS = 5 * 60_000;

/** Runs `run` in a while, and each time after a longer one. */
export const createRetry = (run: () => void) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wait = FIRST_MS;
  return {
    /** Call it after a try that failed. It replaces one that is still waiting. */
    later(): void {
      clearTimeout(timer);
      timer = setTimeout(run, wait);
      wait = Math.min(MAX_MS, wait * 2);
    },
    /** It worked: the next failure starts with a short wait again. */
    stop(): void {
      clearTimeout(timer);
      wait = FIRST_MS;
    },
  };
};
