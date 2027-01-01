import type { LinkPairing } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import { useConnection, useLinkNews } from 'hooks/useLive';
import * as React from 'react';
import { LinkService } from 'services/Link';

const isOver = ({ step }: LinkPairing): boolean => step.state === 'paired' || step.state === 'failed';

/**
 * Linking with one more computer, step by step as the daemon has it. An event says only that something has
 * changed, never the code or the number, so each one leads to a read.
 */
export const useLinking: () => {
  /** What goes on, or how it ended. Null also for one that had ended before this page was opened. */
  pairing: LinkPairing | null;
  busy: boolean;
  /** All of them tell the user when they fail. */
  showCode: () => Promise<void>;
  join: (address: string, code: string) => Promise<void>;
  confirm: (number?: string) => Promise<void>;
  reject: () => Promise<void>;
  cancel: () => Promise<void>;
  reload: () => Promise<void>;
  /** Takes the result off the screen. */
  dismiss: () => void;
} = () => {
  const { busy, run } = useAction();
  const [service] = React.useState(() => new LinkService());
  const [pairing, setPairing] = React.useState<LinkPairing | null>(null);
  const news = useLinkNews();
  const { catchUps } = useConnection();
  const latest = React.useRef(0);
  const mounted = React.useRef(true);
  /** Whether a result belongs to something the owner has seen here. */
  const isFollowed = React.useRef(false);
  /** Made here, and not used yet. */
  const shownCode = React.useRef(false);

  const put = React.useCallback((next: LinkPairing | null) => {
    latest.current++;
    if (next && !isOver(next)) isFollowed.current = true;
    shownCode.current &&= next?.side === 'shows' && next.step.state === 'waiting';
    setPairing(isFollowed.current ? next : null);
  }, []);

  const reload = React.useCallback(async () => {
    const own = ++latest.current;
    // The next event or step asks again, so a failure needs no message of its own.
    const next = await service.pairing().catch(() => undefined);
    if (next !== undefined && own === latest.current) put(next);
  }, [service, put]);

  React.useEffect(() => {
    void reload();
  }, [reload, news, catchUps]);

  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      latest.current++;
      // A code nobody can see any more must not stay usable. It expires anyway if this fails.
      if (shownCode.current) void service.cancel().catch(() => {});
    };
  }, [service]);

  const change = async (action: () => Promise<LinkPairing | null>) => {
    const result = await run(action, { busy: 'linked.add.busy', conflict: 'linked.add.over' });
    if (!mounted.current) return;
    if (result) put(result.value);
    // What happened while it was under way is not in its answer.
    void reload();
  };

  return {
    pairing,
    busy,
    showCode: () =>
      change(async () => {
        const next = await service.showCode();
        if (mounted.current) shownCode.current = true;
        else void service.cancel().catch(() => {});
        return next;
      }),
    join: (address, code) => change(() => service.join(address, code)),
    confirm: number => change(() => service.confirm(number)),
    reject: () =>
      change(async () => {
        await service.reject();
        return service.pairing();
      }),
    cancel: () =>
      change(async () => {
        await service.cancel();
        return null;
      }),
    reload,
    dismiss: () => {
      isFollowed.current = false;
      setPairing(null);
    },
  };
};
