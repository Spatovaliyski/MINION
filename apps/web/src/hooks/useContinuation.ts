import type { Continuation, Id } from '@orc/contracts';
import { useConnection } from 'hooks/useLive';
import * as React from 'react';
import { SessionsService } from 'services/Sessions';

/**
 * Whether the owner can go on with an ended chat, which only the daemon knows. Null until it has said so, and for
 * `sessionId` null. No event tells of it, so it is read again when `version` changes and after the stream caught up.
 */
export const useContinuation: (projectId: Id, sessionId: Id | null, version: string) => { continuation: Continuation | null; refetch: () => void } = (
  projectId,
  sessionId,
  version,
) => {
  const [service] = React.useState(() => new SessionsService());
  const [found, setFound] = React.useState<{ sessionId: Id; continuation: Continuation | null } | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const { catchUps } = useConnection();

  React.useEffect(() => {
    if (sessionId === null) return;
    let cancelled = false;
    service.continuation(projectId, sessionId).then(
      continuation => {
        if (!cancelled) setFound({ sessionId, continuation });
      },
      () => {
        // Without an answer nothing is offered that may be refused.
        if (!cancelled) setFound({ sessionId, continuation: null });
      },
    );
    return () => {
      cancelled = true;
    };
    // `version`, `catchUps` and `attempt` are not read, but another value of them can mean another answer.
  }, [service, projectId, sessionId, version, catchUps, attempt]);

  const refetch = React.useCallback(() => setAttempt(count => count + 1), []);
  return { continuation: found !== null && found.sessionId === sessionId ? found.continuation : null, refetch };
};
