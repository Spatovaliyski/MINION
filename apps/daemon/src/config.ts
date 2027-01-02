import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { OrcError } from '@orc/contracts';

export const DEFAULT_PORT = 4317;
/** Where `vite dev` serves the web app. It passes /api on to the daemon. */
export const DEV_WEB_PORT = 4318;

export interface Config {
  /** 0 takes any free port. */
  port: number;
  /** The port in the link the PC opens, when another server than this one serves the page. Null: decided at start. */
  webPort: number | null;
  /** The port Tailscale passes phones on to. Left out: beside the main port. */
  phonePort?: number;
  /** Undefined: ORC_DATA_DIR, then ~/.minion. */
  dataDir: string | undefined;
  demo: boolean;
  /** `none` is for tests: nothing opens and no link is printed. */
  open: 'browser' | 'print' | 'none';
  /** Started by the desktop app on a Mac, which has next to nothing of what the owner's shell knows. */
  askShell?: boolean;
  /** The built web app. */
  webDist: string;
}

export const HELP = `MINION

  --port <n>       Port to listen on, always on 127.0.0.1 only (${DEFAULT_PORT}, or ORC_PORT)
  --web-port <n>   Port of the link to open, for a page served by Vite (or ORC_WEB_PORT)
  --phone-port <n> Port that Tailscale passes phones on to (the main port + 10, or ORC_PHONE_PORT)
  --data-dir <dir> Where data is kept (~/.minion, or ORC_DATA_DIR)
  --print          Print the link instead of opening it in the browser (or ORC_PRINT=1)
  --demo           Try it with simulated agents and data of its own (or ORC_DEMO=1)
  --help           Show this text`;

const portOf = (text: string | undefined, name: string): number | null => {
  if (text === undefined || text === '') return null;
  const port = Number(text);
  if (!/^\d+$/.test(text) || port > 65535) throw new OrcError('invalid', `${name} must be a port number, not "${text}"`);
  return port;
};
const isOn = (text: string | undefined): boolean => text !== undefined && !['', '0', 'false'].includes(text);

/** Null means that only the help was asked for. */
export const readConfig = (args: string[], env: NodeJS.ProcessEnv): Config | null => {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        port: { type: 'string' },
        'web-port': { type: 'string' },
        'phone-port': { type: 'string' },
        'data-dir': { type: 'string' },
        print: { type: 'boolean' },
        demo: { type: 'boolean' },
        help: { type: 'boolean' },
      },
    }));
  } catch (error) {
    throw new OrcError('invalid', (error as Error).message);
  }
  if (values.help) return null;
  const phonePort = portOf(values['phone-port'], '--phone-port') ?? portOf(env.ORC_PHONE_PORT, 'ORC_PHONE_PORT');
  return {
    port: portOf(values.port, '--port') ?? portOf(env.ORC_PORT, 'ORC_PORT') ?? DEFAULT_PORT,
    webPort: portOf(values['web-port'], '--web-port') ?? portOf(env.ORC_WEB_PORT, 'ORC_WEB_PORT'),
    ...(phonePort !== null && { phonePort }),
    dataDir: values['data-dir'] || env.ORC_DATA_DIR || undefined,
    demo: values.demo ?? isOn(env.ORC_DEMO),
    open: (values.print ?? isOn(env.ORC_PRINT)) ? 'print' : 'browser',
    ...(isOn(env.ORC_ASK_SHELL) && { askShell: true }),
    webDist: fileURLToPath(new URL('../../web/dist', import.meta.url)),
  };
};

/** Demo data never mixes with real accounts and projects, wherever the data folder is. */
export const dataFolder = (base: string, demo: boolean): string => (demo ? path.join(base, 'demo') : base);
