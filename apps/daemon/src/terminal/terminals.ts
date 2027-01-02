import { setTimeout as sleep } from 'node:timers/promises';
import {
  APP_NAME,
  MAX_TERMINALS,
  OrcError,
  SOCKET_CLOSE_UNAUTHORIZED,
  TERMINAL_KEPT_CHARS,
  TERMINAL_MAX_WAITING_BYTES,
  terminalInputSchema,
  type Id,
  type Pty,
  type TerminalOutput,
  type TerminalView,
} from '@orc/contracts';
import type { Git } from '@orc/git';
import type { WebSocket } from 'ws';
import type { Core } from '../core.ts';
import { need, needProject } from '../emit.ts';
import type { Handlers, Visitor } from '../http/routes.ts';
import { describeError } from '../log.ts';
import { needTask } from '../tasks/steps.ts';

const HEARTBEAT_MS = 30_000;
/** A close is polite. A page that doesn't answer it is cut off, but one that is only slow still gets the last output. */
const CLOSE_GRACE_MS = 5_000;
const STOP_GRACE_MS = 500;
/** Where a cut text looks for its next line. Longer lines are left cut. */
const MAX_LINE = 10_000;

interface Watcher {
  socket: WebSocket;
  visitor: Visitor;
  alive: boolean;
}

interface Terminal {
  view: TerminalView;
  folder: string;
  pty: Pty;
  /** The last of its output in pieces, because one long text would be copied for each new piece. */
  kept: string[];
  keptChars: number;
  watchers: Set<Watcher>;
  isPaused: boolean;
  /** One that is being closed shows itself no more, and can't be opened again. */
  isClosing: boolean;
}

export interface Terminals {
  handlers: Handlers;
  /** The device, host and origin have been checked, and that it is the PC itself. */
  connect(socket: WebSocket, id: string, visitor: Visitor): void;
  /** Ends those that were opened in this folder, before it goes away. */
  endIn(folder: string): Promise<void>;
  hasIn(folder: string): boolean;
  /** Ends all of them. None can be opened afterwards. */
  stop(): Promise<void>;
}

/** From the next whole line on: a cut can be in the middle of a code, and its rest would stand on the screen. */
const lastOf = (pieces: string[]): string => {
  const text = pieces.join('');
  if (text.length <= TERMINAL_KEPT_CHARS) return text;
  const from = text.length - TERMINAL_KEPT_CHARS;
  const line = text.indexOf('\n', from);
  return text.slice(line === -1 || line - from > MAX_LINE ? from : line + 1);
};

/**
 * Shells for the owner at this PC. They live in memory only: what is on the screen is neither stored nor logged nor
 * redacted, and it reaches nobody but a page on the PC. The page says which project or task, never which folder.
 */
export const createTerminals = ({ store, platform, newId, log }: Core, git: Pick<Git, 'isFolderOf'>): Terminals => {
  const terminals = new Map<Id, Terminal>();
  /** Those that are being opened count too, or several requests at once could go over the limit. */
  const opening = new Set<Promise<unknown>>();
  /** Sockets that were asked to close and are still there. They would keep the server from closing. */
  const leaving = new Set<WebSocket>();
  let isStopped = false;

  const folderOf = async (projectId: Id, taskId: Id | undefined): Promise<string> => {
    const { rootPath } = needProject(store.read, projectId);
    const task = taskId === undefined ? null : needTask(store.read, taskId);
    if (task && task.projectId !== projectId) throw new OrcError('not_found', 'This task does not exist');
    if (task?.worktree === null) throw new OrcError('not_found', 'This task has no folder');
    const folder = task?.worktree ?? rootPath;
    // Something else can have taken its place.
    if (!(await git.isFolderOf(rootPath, task?.worktree ?? undefined))) throw new OrcError('rule_broken', 'This folder is gone, or no longer belongs to the project');
    return folder;
  };

  const send = ({ socket }: Watcher, frame: TerminalOutput, sent?: () => void): void => socket.send(JSON.stringify(frame), sent);

  const leave = (terminal: Terminal, watcher: Watcher, code: number, reason: string): void => {
    const { socket } = watcher;
    terminal.watchers.delete(watcher);
    leaving.add(socket);
    const late = setTimeout(() => socket.terminate(), CLOSE_GRACE_MS);
    late.unref();
    socket.once('close', () => {
      clearTimeout(late);
      leaving.delete(socket);
    });
    socket.close(code, reason);
    goOn(terminal);
  };

  /** Lets the program write again once every page has room. */
  const goOn = (terminal: Terminal): void => {
    if (!terminal.isPaused || [...terminal.watchers].some(({ socket }) => socket.bufferedAmount > TERMINAL_MAX_WAITING_BYTES / 2)) return;
    terminal.isPaused = false;
    terminal.pty.resume();
  };

  /** False when the device was removed meanwhile, or its address is not allowed any more. */
  const mayStay = (terminal: Terminal, watcher: Watcher): boolean => {
    if (store.read.device(watcher.visitor.device?.id ?? '')?.revokedAt !== null) leave(terminal, watcher, SOCKET_CLOSE_UNAUTHORIZED, 'revoked');
    else if (!watcher.visitor.isHostAllowed()) leave(terminal, watcher, 1008, 'host');
    return terminal.watchers.has(watcher);
  };

  const keep = (terminal: Terminal, data: string): void => {
    terminal.kept.push(data);
    terminal.keptChars += data.length;
    while (terminal.keptChars - terminal.kept[0]!.length >= TERMINAL_KEPT_CHARS) terminal.keptChars -= terminal.kept.shift()!.length;
  };

  const onData = (terminal: Terminal, data: string): void => {
    keep(terminal, data);
    for (const watcher of terminal.watchers) {
      send(watcher, { t: 'output', data }, () => goOn(terminal));
      if (terminal.isPaused || watcher.socket.bufferedAmount <= TERMINAL_MAX_WAITING_BYTES) continue;
      terminal.isPaused = true;
      terminal.pty.pause();
    }
  };

  const onExit = (terminal: Terminal, exitCode: number): void => {
    terminal.view.exitCode = exitCode;
    for (const watcher of [...terminal.watchers]) {
      send(watcher, { t: 'exit', exitCode });
      leave(terminal, watcher, 1000, 'ended');
    }
    // What it left running in the background has no terminal any more.
    terminal.pty.kill().catch((error: unknown) => log('warn', 'A program from a terminal could not be ended', describeError(error)));
  };

  const open = async (projectId: Id, { taskId, columns, rows }: { taskId?: Id | undefined; columns: number; rows: number }): Promise<TerminalView> => {
    const cwd = await folderOf(projectId, taskId);
    let terminal: Terminal | null = null;
    const early: string[] = [];
    const pty = await platform.openShell({ cwd, columns, rows, onData: data => (terminal ? onData(terminal, data) : void early.push(data)) });
    const view: TerminalView = { id: newId(), projectId, taskId: taskId ?? null, shell: pty.shell, exitCode: null };
    const made: Terminal = { view, folder: cwd, pty, kept: [], keptChars: 0, watchers: new Set(), isPaused: false, isClosing: false };
    terminal = made;
    for (const data of early) keep(made, data);
    terminals.set(view.id, made);
    void pty.exit.then(exitCode => onExit(made, exitCode));
    // It may have gone while the shell started, and then nobody has ended this one.
    if (isStopped || store.read.project(projectId)?.archivedAt !== null) {
      await end(made);
      throw new OrcError('not_found', 'This project does not exist');
    }
    return view;
  };

  /** It stays in the list when something in it can't be ended, so that the owner can try again. */
  const end = async (terminal: Terminal): Promise<void> => {
    terminal.isClosing = true;
    try {
      await terminal.pty.kill();
      terminals.delete(terminal.view.id);
    } finally {
      terminal.isClosing = false;
    }
  };

  const endAll = async (which: (terminal: Terminal) => boolean): Promise<void> => {
    // One that is just being opened would be missed.
    await Promise.allSettled([...opening]);
    const ended = await Promise.allSettled([...terminals.values()].filter(which).map(end));
    for (const result of ended) if (result.status === 'rejected') throw result.reason;
  };

  const unsubscribe = store.subscribe(events => {
    for (const event of events) {
      if (event.type !== 'project.removed') continue;
      const { projectId } = event.payload;
      endAll(({ view }) => view.projectId === projectId).catch((error: unknown) => log('error', 'A terminal of a removed project could not be ended', describeError(error)));
    }
    if (!events.some(({ type }) => type === 'device.revoked' || type === 'settings.updated')) return;
    for (const terminal of terminals.values()) for (const watcher of [...terminal.watchers]) mayStay(terminal, watcher);
  });

  // A page that hangs would otherwise keep the program waiting for ever.
  const heartbeat = setInterval(() => {
    for (const terminal of terminals.values()) {
      for (const watcher of [...terminal.watchers]) {
        if (watcher.alive) {
          watcher.alive = false;
          watcher.socket.ping();
          continue;
        }
        terminal.watchers.delete(watcher);
        watcher.socket.terminate();
        goOn(terminal);
      }
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  return {
    handlers: {
      listTerminals: ({ params: { id } }) => {
        needProject(store.read, id);
        return [...terminals.values()].filter(({ view, isClosing }) => view.projectId === id && !isClosing).map(({ view }) => view);
      },
      openTerminal: async ({ params: { id }, body }) => {
        if (isStopped) throw new OrcError('unavailable', `${APP_NAME} is closing`);
        if (terminals.size + opening.size >= MAX_TERMINALS) throw new OrcError('conflict', `There are ${MAX_TERMINALS} terminals already. Close one first`);
        const made = open(id, body);
        // Everything up to here ran in one go, so the next request already counts this one.
        opening.add(made);
        try {
          return await made;
        } finally {
          opening.delete(made);
        }
      },
      closeTerminal: async ({ params: { id } }) => {
        await end(need(terminals.get(id), 'terminal'));
        return { ok: true };
      },
    },
    connect: (socket, id, visitor) => {
      // Without a listener a broken connection would end the daemon.
      socket.on('error', () => {});
      const terminal = terminals.get(id);
      if (!terminal || terminal.isClosing) return socket.close(1008, 'not_found');
      const watcher: Watcher = { socket, visitor, alive: true };
      socket.on('pong', () => void (watcher.alive = true));
      socket.on('close', () => {
        terminal.watchers.delete(watcher);
        goOn(terminal);
      });
      terminal.watchers.add(watcher);
      // It was checked before the socket opened. What was revoked in between reached nobody.
      if (!mayStay(terminal, watcher)) return;
      send(watcher, { t: 'start', terminal: terminal.view, data: lastOf(terminal.kept) });
      const { exitCode } = terminal.view;
      if (exitCode !== null) {
        send(watcher, { t: 'exit', exitCode });
        return leave(terminal, watcher, 1000, 'ended');
      }
      socket.on('message', (data, isBinary) => {
        if (!terminal.watchers.has(watcher)) return;
        const input = isBinary ? null : readInput(String(data));
        if (!input) return leave(terminal, watcher, 1008, 'input');
        if (input.t === 'input') terminal.pty.write(input.data);
        else terminal.pty.resize(input.columns, input.rows);
      });
    },
    hasIn: folder => [...terminals.values()].some(terminal => terminal.folder === folder),
    endIn: folder => endAll(terminal => terminal.folder === folder),
    stop: async () => {
      isStopped = true;
      unsubscribe();
      clearInterval(heartbeat);
      await endAll(() => true);
      if (leaving.size > 0) await sleep(STOP_GRACE_MS);
      for (const socket of leaving) socket.terminate();
    },
  };
};

const readInput = (text: string) => {
  try {
    return terminalInputSchema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
};
