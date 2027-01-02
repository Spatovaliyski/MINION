import type { LentWorkList } from '@orc/contracts';
import { useInterval } from 'hooks/useInterval';
import { useLinkNews } from 'hooks/useLive';
import * as React from 'react';
import { LentWorkService } from 'services/LentWork';

/** None of it is part of the event stream, because events are stored. */
const FOLLOW_MS = 3000;

/** What runs here for others and what ended lately, read again while the page is seen. Keeps the last answer. */
export const useLentWorks: () => { works: LentWorkList | null; error: boolean; reload: () => Promise<void> } = () => {
  const [service] = React.useState(() => new LentWorkService());
  const [works, setWorks] = React.useState<LentWorkList | null>(null);
  const [error, setError] = React.useState(false);
  const news = useLinkNews();
  const latest = React.useRef(0);

  const reload = React.useCallback(async () => {
    const read = ++latest.current;
    try {
      const next = await service.list();
      if (read !== latest.current) return;
      setWorks(next);
      setError(false);
    } catch {
      // Told in place, and the next read follows soon.
      if (read === latest.current) setError(true);
    }
  }, [service]);

  React.useEffect(() => {
    void reload();
    return () => {
      latest.current++;
    };
  }, [reload, news]);
  useInterval(() => (document.visibilityState === 'hidden' ? undefined : reload()), FOLLOW_MS);

  return { works, error, reload };
};
