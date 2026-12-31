import type { Id, PushView } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import { useConnection, usePushNews } from 'hooks/useLive';
import * as React from 'react';
import { ProjectsService } from 'services/Projects';
import { choiceOf } from 'utils/push';

/**
 * What is merged but not on the remote yet. It isn't part of the event stream, so it is read again after a
 * merge, a push or a lost connection, and when the owner comes back to the page: they may have used Git
 * themselves. `push` is null until it is there and then keeps the last answer. `current` is the same, but null
 * as long as something newer is on its way: work must never be called pushed on the word of an old answer.
 */
export const usePush: (projectId: Id) => {
  push: PushView | null;
  current: PushView | null;
  busy: boolean;
  /** Pushes exactly what `shown` names. Resolves false when it couldn't be started, after telling the user. */
  send: (shown: PushView) => Promise<boolean>;
} = projectId => {
  const [service] = React.useState(() => new ProjectsService());
  const { busy, run } = useAction();
  const news = usePushNews(projectId);
  const { catchUps } = useConnection();
  const [visits, visit] = React.useReducer((count: number) => count + 1, 0);
  const version = `${projectId} ${news} ${catchUps}`;
  const [read, setRead] = React.useState<{ projectId: Id; version: string | null; view: PushView } | null>(null);

  React.useEffect(() => {
    window.addEventListener('focus', visit);
    return () => window.removeEventListener('focus', visit);
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    service.waitingPush(projectId).then(
      view => {
        if (!cancelled) setRead({ projectId, version, view });
      },
      () => {
        if (!cancelled) setRead(old => old && { ...old, version: null });
      },
    );
    return () => {
      cancelled = true;
    };
    // `visits` is not read, but another value of it can mean another answer.
  }, [service, projectId, version, visits]);

  return {
    push: read?.projectId === projectId ? read.view : null,
    current: read?.version === version ? read.view : null,
    busy,
    send: async shown => {
      const choice = choiceOf(shown);
      const sent = choice && (await run(() => service.push(projectId, choice)));
      if (sent) setRead({ projectId, version, view: sent.value });
      return Boolean(sent);
    },
  };
};
