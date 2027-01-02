import { OrcError, type DaemonFailure, type FromDaemon, type ToDaemon } from '@orc/contracts';
import type { App } from './app.ts';

/** The program that started the daemon and talks to it, such as the desktop app. */
export interface Parent {
  send(message: FromDaemon): void;
  onMessage(listener: (message: ToDaemon) => void): void;
  /** It ended or cut the line. */
  onGone(listener: () => void): void;
}

type Served = Pick<App, 'port' | 'newLink' | 'workingAgents' | 'stop'>;

const failureOf = (error: unknown): DaemonFailure => {
  if (error instanceof OrcError && error.code === 'conflict') return 'already_running';
  return (error as NodeJS.ErrnoException).code === 'EADDRINUSE' ? 'port_taken' : 'other';
};

/**
 * Runs the daemon for a parent. Without the parent nobody could open or stop it, and it would
 * hold the data folder against the next start, so it ends with it.
 */
export const serveParent = async (
  parent: Parent,
  start: () => Promise<Served>,
  exit: (code: number) => void,
): Promise<void> => {
  let app: Served | null = null;
  let wanted = true;
  let ending = false;
  const end = () => {
    wanted = false;
    if (!app || ending) return;
    ending = true;
    void app.stop().then(
      () => exit(0),
      () => exit(1),
    );
  };
  // Listened to before the start, which takes a while: the parent may leave during it.
  parent.onGone(end);
  parent.onMessage(message => {
    if (message.type === 'stop') return end();
    if (!app) return;
    if (message.type === 'link') parent.send({ type: 'link', url: app.newLink() });
    else if (message.type === 'working') parent.send({ type: 'working', agents: app.workingAgents() });
  });

  try {
    app = await start();
  } catch (error) {
    parent.send({ type: 'failed', reason: failureOf(error), message: (error as Error).message });
    return exit(1);
  }
  if (!wanted) return end();
  parent.send({ type: 'ready', port: app.port });
};
