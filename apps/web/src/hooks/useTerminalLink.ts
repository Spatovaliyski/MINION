import { SOCKET_CLOSE_UNAUTHORIZED, type Id, type TerminalInput, type TerminalOutput } from '@orc/contracts';
import * as React from 'react';
import { TerminalsService } from 'services/Terminals';

/** The first try comes at once after a short break, such as a restart. Later ones don't hurry. */
const RETRY_MS = [250, 1_000, 2_000, 5_000] as const;
/** What the daemon closes with when it knows no such terminal, or doesn't understand the page. */
const REFUSED = 1008;

export type LinkState = 'connecting' | 'open' | 'lost' | 'ended' | 'gone' | 'refused';

/**
 * The connection to one terminal, made again whenever it is lost. Each one begins with what was on the screen, so
 * `onStart` has to clear it. The handlers may change between renders.
 */
export const useTerminalLink: (
  id: Id,
  handlers: {
    onStart: (data: string) => void;
    onOutput: (data: string) => void;
    onEnd: (exitCode: number) => void;
  },
) => {
  state: LinkState;
  send: (frame: TerminalInput) => void;
  /** Begins again with the last of the output, for a page that can't keep up with it. */
  skipAhead: () => void;
} = (id, handlers) => {
  const [service] = React.useState(() => new TerminalsService());
  const [state, setState] = React.useState<LinkState>('connecting');
  const latest = React.useRef(handlers);
  latest.current = handlers;
  const link = React.useRef<{ connection: TerminalsService.Connection; restart: () => void } | null>(null);

  React.useEffect(() => {
    let tries = 0;
    let isOver = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let connection: TerminalsService.Connection;

    const onFrame = (frame: TerminalOutput) => {
      if (frame.t === 'output') return latest.current.onOutput(frame.data);
      if (frame.t === 'start') {
        tries = 0;
        setState('open');
        return latest.current.onStart(frame.data);
      }
      isOver = true;
      setState('ended');
      latest.current.onEnd(frame.exitCode);
    };
    const onClose = (code: number) => {
      if (isOver) return;
      if (code === SOCKET_CLOSE_UNAUTHORIZED) return setState('refused');
      if (code === REFUSED) return setState('gone');
      setState('lost');
      timer = setTimeout(connect, RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)]);
    };
    const connect = () => {
      connection = service.connect(id, { onFrame, onClose });
      link.current = {
        connection,
        restart: () => {
          connection.close();
          connect();
        },
      };
    };

    setState('connecting');
    connect();
    return () => {
      isOver = true;
      clearTimeout(timer);
      connection.close();
      link.current = null;
    };
  }, [service, id]);

  const send = React.useCallback((frame: TerminalInput) => link.current?.connection.send(frame), []);
  const skipAhead = React.useCallback(() => link.current?.restart(), []);
  return { state, send, skipAhead };
};
