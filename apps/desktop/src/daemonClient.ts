import { spawn } from 'node:child_process';
import type { DaemonFailure, FromDaemon, LookedPage, ToDaemon, VideoLook, VideoSeen, WorkingNow } from '@orc/contracts';
import type { Look } from './look.ts';

/** Ending the running turns takes a moment. After this the daemon is ended the hard way. */
const STOP_TIMEOUT_MS = 30_000;
const START_TIMEOUT_MS = 60_000;
/** A daemon that is this slow to say who works is not well. */
const ANSWER_TIMEOUT_MS = 5_000;
const ERROR_CHARS = 2_000;

export class DaemonError extends Error {
  readonly reason: DaemonFailure;

  constructor(reason: DaemonFailure, message: string) {
    super(message);
    this.reason = reason;
  }
}

export interface Daemon {
  port: number;
  /** A new one-time link to the page on this computer. */
  newLink(): Promise<string>;
  /** What runs there right now. Rejects when it doesn't answer. */
  working(): Promise<WorkingNow>;
  stop(): Promise<void>;
}

export interface DaemonStart {
  /** The Node that runs it. */
  node: string;
  entry: string;
  env: NodeJS.ProcessEnv;
  /** It ended without being asked to. */
  onCrash(details: string): void;
  /** An agent wants to see a page. */
  onLook(wanted: Look): Promise<LookedPage | { problem: string }>;
  /** An agent wants to see more of a video. */
  onWatch(wanted: VideoLook): Promise<VideoSeen | { problem: string }>;
  /** A linked computer says that it has this newer version. */
  onNewer(version: string): void;
  stopTimeoutMs?: number;
}

export const startDaemon = ({ node, entry, env, onCrash, onLook, onWatch, onNewer, stopTimeoutMs = STOP_TIMEOUT_MS }: DaemonStart): Promise<Daemon> =>
  new Promise((resolve, reject) => {
    const child = spawn(node, [entry], { env, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true });
    let errors = '';
    child.stderr?.on('data', chunk => (errors = (errors + String(chunk)).slice(-ERROR_CHARS)));

    let state: 'starting' | 'running' | 'stopping' | 'ended' = 'starting';
    const waiting: ((url: string) => void)[] = [];
    const counting: ((now: WorkingNow) => void)[] = [];
    const ended = new Promise<void>(done => child.once('close', () => done()));
    const send = (message: ToDaemon) => child.connected && child.send(message);

    const fail = (error: DaemonError) => {
      if (state !== 'starting') return;
      state = 'ended';
      clearTimeout(tooLong);
      child.kill();
      reject(error);
    };
    const tooLong = setTimeout(() => fail(new DaemonError('other', `It did not start in time. ${errors}`)), START_TIMEOUT_MS);

    const daemon = (port: number): Daemon => ({
      port,
      newLink: () =>
        new Promise((answer, refuse) => {
          if (state !== 'running') return refuse(new DaemonError('other', 'It is not running'));
          waiting.push(answer);
          send({ type: 'link' });
        }),
      working: () =>
        new Promise((answer, refuse) => {
          if (state !== 'running') return refuse(new DaemonError('other', 'It is not running'));
          const tooSlow = setTimeout(() => refuse(new DaemonError('other', 'It did not answer')), ANSWER_TIMEOUT_MS);
          counting.push(now => {
            clearTimeout(tooSlow);
            answer(now);
          });
          send({ type: 'working' });
        }),
      stop: async () => {
        if (state === 'ended') return;
        state = 'stopping';
        send({ type: 'stop' });
        const hard = setTimeout(() => child.kill('SIGKILL'), stopTimeoutMs);
        await ended;
        clearTimeout(hard);
      },
    });

    child.on('message', message => {
      const answer = message as FromDaemon;
      if (answer.type === 'failed') return fail(new DaemonError(answer.reason, answer.message));
      if (answer.type === 'link') return waiting.shift()?.(answer.url);
      if (answer.type === 'working') return counting.shift()?.(answer.now);
      if (answer.type === 'newer') return onNewer(answer.version);
      if (answer.type === 'look') {
        const { id, ...wanted } = answer;
        return void onLook(wanted).then(page => send({ type: 'looked', id, page }));
      }
      if (answer.type === 'watch') {
        const { id, wanted } = answer;
        return void onWatch(wanted).then(seen => send({ type: 'watched', id, seen }));
      }
      if (state !== 'starting') return;
      state = 'running';
      clearTimeout(tooLong);
      resolve(daemon(answer.port));
    });
    child.on('error', error => fail(new DaemonError('other', error.message)));
    child.on('close', code => {
      if (state === 'starting') return fail(new DaemonError('other', errors || `It ended with code ${code}`));
      const wasRunning = state === 'running';
      state = 'ended';
      if (wasRunning) onCrash(errors || `It ended with code ${code}`);
    });
  });
