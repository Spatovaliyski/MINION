import { OrcError, type Id, type LentWorkPage, type TimelineItem } from '@orc/contracts';
import { useInterval } from 'hooks/useInterval';
import * as React from 'react';
import { LentWorkService } from 'services/LentWork';
import { withNews } from 'utils/lentWork';

const FOLLOW_MS = 1000;
/** Only to notice that it is no longer kept. */
const ENDED_MS = 15_000;

export type ShownPage = Omit<LentWorkPage, 'steps' | 'firstSeq'> & { items: readonly TimelineItem[] };

/**
 * One piece of work for another computer, followed while the page is seen: each read asks only for what is new. `isGone`: nothing of it is
 * kept any more. Mount it with the ids as its key.
 */
export const useLentPage: (machineId: Id, jobId: Id) => { page: ShownPage | null; isGone: boolean; error: boolean; reload: () => Promise<void> } = (machineId, jobId) => {
  const [service] = React.useState(() => new LentWorkService());
  const [page, setPage] = React.useState<ShownPage | null>(null);
  const [isGone, setIsGone] = React.useState(false);
  const [error, setError] = React.useState(false);
  const known = React.useRef<ShownPage | null>(null);
  const reading = React.useRef<symbol | null>(null);

  const reload = React.useCallback(async () => {
    // A slow answer is waited for: the next question would be for the same.
    if (reading.current) return;
    const own = Symbol();
    reading.current = own;
    try {
      const last = known.current;
      const { steps, firstSeq, ...next } = await service.page(machineId, jobId, last?.revision ?? 0);
      if (reading.current !== own) return;
      setError(false);
      if (last && last.revision === next.revision && last.work.state === next.work.state) return;
      known.current = { ...next, items: withNews(last?.items ?? [], { turn: next.turn, steps, firstSeq }) };
      setPage(known.current);
    } catch (error) {
      if (reading.current !== own) return;
      if (error instanceof OrcError && error.code === 'not_found') setIsGone(true);
      else setError(true);
    } finally {
      if (reading.current === own) reading.current = null;
    }
  }, [service, machineId, jobId]);

  React.useEffect(() => {
    void reload();
    return () => {
      reading.current = null;
    };
  }, [reload]);
  useInterval(() => (document.visibilityState === 'hidden' ? undefined : reload()), isGone ? null : page?.work.state === 'ended' ? ENDED_MS : FOLLOW_MS);

  return { page, isGone, error, reload };
};
