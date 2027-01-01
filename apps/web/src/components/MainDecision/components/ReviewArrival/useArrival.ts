import type { HandoverReview, Id } from '@orc/contracts';
import * as React from 'react';
import { LinkService } from 'services/Link';

/** What came along with an arrived project. Read once the caller is mounted; it doesn't change. The page shows `error` in its place. */
export const useArrival: (handoverId: Id) => { review: HandoverReview | null; error: boolean; refetch: () => void } = handoverId => {
  const [service] = React.useState(() => new LinkService());
  const [state, setState] = React.useState<{ review: HandoverReview | null; error: boolean }>({ review: null, error: false });
  const [tries, setTries] = React.useState(0);

  React.useEffect(() => {
    let cancelled = false;
    setState({ review: null, error: false });
    service.review(handoverId).then(
      review => !cancelled && setState({ review, error: false }),
      () => !cancelled && setState({ review: null, error: true }),
    );
    return () => {
      cancelled = true;
    };
  }, [service, handoverId, tries]);

  return { ...state, refetch: () => setTries(count => count + 1) };
};
