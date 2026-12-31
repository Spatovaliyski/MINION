export const NOT_YET = Symbol('not yet');

/** `work` goes on in the background after an abort. Its later failure is not reported anywhere. */
export const unlessAborted = <T>(work: Promise<T>, signal: AbortSignal): Promise<T | typeof NOT_YET> =>
  new Promise((resolve, reject) => {
    const stop = () => resolve(NOT_YET);
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });

export const within = async <T>(work: Promise<T>, ms: number): Promise<T | typeof NOT_YET> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<typeof NOT_YET>(resolve => (timer = setTimeout(() => resolve(NOT_YET), ms)))]);
  } finally {
    clearTimeout(timer);
  }
};
