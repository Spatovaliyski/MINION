import type { LinkState } from '@orc/contracts';
import { useErrorToast } from 'hooks/useErrorToast';
import { useConnection, useLinkNews } from 'hooks/useLive';
import * as React from 'react';
import { LinkService } from 'services/Link';

/**
 * The linked computers, and whether others can reach this one. Read again after each event about them. `link`
 * is null until the first answer and then keeps the last one. Mount it only while LINK_ENABLED is true: the
 * daemon has no answer otherwise.
 */
export const useLinkState: () => {
  link: LinkState | null;
  /** There is no answer at all. */
  error: boolean;
  reload: () => Promise<void>;
  /** Shows what a change has answered. */
  put: (link: LinkState) => void;
} = () => {
  const { toastError } = useErrorToast();
  const [service] = React.useState(() => new LinkService());
  const [link, setLink] = React.useState<LinkState | null>(null);
  const [error, setError] = React.useState(false);
  const news = useLinkNews();
  const { catchUps } = useConnection();
  /** Only the latest read or change counts, whatever arrives last. */
  const latest = React.useRef(0);

  const put = React.useCallback((next: LinkState) => {
    latest.current++;
    setLink(next);
    setError(false);
  }, []);

  const reload = React.useCallback(async () => {
    const own = ++latest.current;
    try {
      const next = await service.state();
      if (own === latest.current) put(next);
    } catch (error) {
      if (own !== latest.current) return;
      setError(true);
      toastError(error);
    }
  }, [service, put, toastError]);

  React.useEffect(() => {
    void reload();
  }, [reload, news, catchUps]);
  React.useEffect(
    () => () => {
      latest.current++;
    },
    [],
  );

  return { link, error: error && link === null, reload, put };
};
