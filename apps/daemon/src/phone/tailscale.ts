import { isIPv4 } from 'node:net';
import { z } from 'zod';
import type { CommandResult } from '@orc/contracts';
import type { Core } from '../core.ts';

/** `serve` got the form used here in this version. */
const OLDEST = [1, 52] as const;
const ASK_TIMEOUT_MS = 10_000;
/** Without permission from the network, `serve` prints a page and waits until somebody has opened it. */
const SERVE_TIMEOUT_MS = 20_000;
const HTTPS_PORT = 443;

const PAGES = {
  https: 'https://console.tailscale.com/admin/dns',
  machines: 'https://console.tailscale.com/admin/machines',
};

const statusSchema = z.object({
  BackendState: z.string(),
  Self: z.object({ DNSName: z.string().nullish(), TailscaleIPs: z.array(z.string()).nullish() }).nullish(),
  CertDomains: z.array(z.string()).nullish(),
});

const handlerSchema = z.looseObject({ Proxy: z.string().optional(), Path: z.string().optional() });
const portsSchema = z.object({
  TCP: z.record(z.string(), z.looseObject({ HTTPS: z.boolean().optional() })).nullish(),
  Web: z.record(z.string(), z.object({ Handlers: z.record(z.string(), handlerSchema).nullish() })).nullish(),
  AllowFunnel: z.record(z.string(), z.boolean()).nullish(),
});
/** `tailscale serve status --json`. The fields come from Tailscale's source: its documentation doesn't name them. */
const serveConfigSchema = portsSchema.extend({
  /** Commands that still run in some terminal. They win over what is stored. */
  Foreground: z.record(z.string(), portsSchema).nullish(),
});
const KNOWN_FIELDS = ['TCP', 'Web', 'AllowFunnel', 'Foreground', 'Services'];

/** Where Tailscale stands, as far as our route needs it. */
export type Network =
  | { state: 'ready'; host: string; addresses: string[] }
  | { state: 'not_installed' | 'signed_out' | 'needs_https' | 'failed'; note: string; actionUrl: string | null; host: string | null };

/** What the address of this PC leads to now. */
export interface Route {
  /** The program behind `/`, null when nothing is there. */
  target: string | null;
  /** Anything else than one program behind `/`, in words. Null when there is nothing else. */
  other: string | null;
  /** Open to the whole internet. */
  isPublic: boolean;
}

export type Outcome = { ok: true } | { ok: false; note: string; actionUrl: string | null };

export interface Tailscale {
  /** The IPv4 addresses this computer has in its private network now. None when Tailscale isn't there or isn't connected. */
  addresses(): Promise<string[]>;
  network(): Promise<Network>;
  /** Throws when the answer can't be understood: a route nobody can read must not be replaced. */
  route(host: string): Promise<Route>;
  /** For this private network only. Replaces what is behind `/`, so look at `route` first. */
  setRoute(target: string): Promise<Outcome>;
  /** Removes what is behind `/` and nothing else. */
  removeRoute(): Promise<Outcome>;
}

const withoutSlash = (target: string): string => target.replace(/\/$/, '');

const describeHandler = (path: string, { Proxy: proxy, Path: folder }: z.infer<typeof handlerSchema>): string =>
  `${path} leads to ${proxy ?? (folder ? `the folder ${folder}` : 'a fixed answer')}`;

export const readRoute = (config: unknown, host: string): Route => {
  const whole = serveConfigSchema.parse(config ?? {});
  const fields = Object.keys(config ?? {});
  if (fields.length > 0 && !fields.some(field => KNOWN_FIELDS.includes(field))) throw new Error(`Unknown fields: ${fields.join(', ')}`);

  const address = `${host}:${HTTPS_PORT}`;
  const temporary = Object.values(whole.Foreground ?? {}).filter(({ TCP }) => TCP?.[HTTPS_PORT]);
  const isPublic = [whole, ...temporary].some(part => part.AllowFunnel?.[address] === true);
  const port = whole.TCP?.[HTTPS_PORT];
  if (port && !port.HTTPS) return { target: null, other: 'a program takes the whole port', isPublic };
  // Entries under another name stay from before this PC was renamed. Nobody reaches them.
  const { '/': main, ...rest } = whole.Web?.[address]?.Handlers ?? {};
  const others = Object.entries(rest).map(([path, handler]) => describeHandler(path, handler));
  if (main && main.Proxy === undefined) others.unshift(describeHandler('/', main));
  if (temporary.length > 0) others.push('a "tailscale serve" command is still running in a terminal');
  return { target: main?.Proxy === undefined ? null : withoutSlash(main.Proxy), other: others.join(', ') || null, isPublic };
};

const readStatus = (text: string): z.infer<typeof statusSchema> | null => {
  try {
    return statusSchema.parse(JSON.parse(text));
  } catch {
    return null;
  }
};

/** The first line that says something. Go programs like to put a warning or a blank line in front. */
const complaint = ({ stderr, stdout, error, timedOut }: CommandResult): string => {
  if (timedOut) return 'Tailscale did not answer in time';
  const lines = `${stderr}\n${stdout}`.split('\n').map(line => line.trim());
  const line = lines.find(text => text !== '' && !/^warning/i.test(text)) ?? error ?? 'Tailscale gave no reason';
  return `Tailscale says: ${line.slice(0, 300)}`;
};

const consentPage = ({ stdout, stderr }: CommandResult): string | null =>
  /https:\/\/(?:login|console)\.tailscale\.com\/\S+/.exec(`${stdout}\n${stderr}`)?.[0] ?? null;

/**
 * Speaks to the `tailscale` command, as documented at tailscale.com/kb/1242/tailscale-serve
 * (validated January 2026) and tailscale.com/kb/1080/cli (December 2026). It never signs in or out and never changes
 * anything but our own route.
 */
export const createTailscale = ({ store, platform, dataDir }: Core): Tailscale => {
  const find = () => platform.findProgram('tailscale', store.read.settings().machine.programs.tailscale);

  const run = async (args: string[], timeoutMs: number): Promise<CommandResult> => {
    const program = await find();
    if (!program) return { code: null, signal: null, error: 'Tailscale was not found', stdout: '', stderr: '', timedOut: false, truncated: false };
    // Without the variable, the Mac app may open its window instead of answering.
    return platform.exec(program.path, args, { cwd: dataDir, env: platform.minimalEnv({ TAILSCALE_BE_CLI: '1' }), timeoutMs });
  };

  const change = async (args: string[]): Promise<Outcome> => {
    const result = await run(args, SERVE_TIMEOUT_MS);
    if (result.code === 0) return { ok: true };
    return { ok: false, note: complaint(result), actionUrl: consentPage(result) };
  };

  return {
    addresses: async () => {
      if (!(await find())) return [];
      const result = await run(['status', '--json'], ASK_TIMEOUT_MS);
      const status = result.code === 0 ? readStatus(result.stdout) : null;
      return status?.BackendState === 'Running' ? (status.Self?.TailscaleIPs ?? []).filter(address => isIPv4(address)) : [];
    },
    network: async () => {
      const missing = (state: Exclude<Network['state'], 'ready'>, note: string, rest: { actionUrl?: string; host?: string } = {}): Network => ({
        state,
        note,
        actionUrl: rest.actionUrl ?? null,
        host: rest.host ?? null,
      });
      const program = await find();
      if (!program) return missing('not_installed', 'Install Tailscale on this computer and on your phone, and sign in to the same account on both');
      const [major = 0, minor = 0] = program.version.split('.').map(Number);
      if (major < OLDEST[0] || (major === OLDEST[0] && minor < OLDEST[1])) {
        return missing('failed', `Tailscale ${program.version} is too old. Update it to ${OLDEST.join('.')} or newer`);
      }

      const result = await run(['status', '--json'], ASK_TIMEOUT_MS);
      if (result.code !== 0) {
        const isStopped = !result.timedOut && /failed to connect|is tailscale running/i.test(result.stderr + result.stdout);
        return isStopped ? missing('signed_out', 'Start Tailscale on this computer and sign in') : missing('failed', complaint(result));
      }
      const status = readStatus(result.stdout);
      if (!status) return missing('failed', 'Tailscale gave an answer that this version of the app does not understand');

      const { BackendState: backend, Self: self, CertDomains: certificates } = status;
      if (backend === 'NeedsMachineAuth') {
        return missing('failed', 'This computer has to be approved in your Tailscale network first', { actionUrl: PAGES.machines });
      }
      if (backend === 'Starting') return missing('failed', 'Tailscale is still connecting. This is checked again within a minute');
      if (backend === 'Stopped') return missing('signed_out', 'Tailscale is switched off on this computer. Connect it');
      if (backend !== 'Running') return missing('signed_out', 'Sign in to Tailscale on this computer');

      const host = (self?.DNSName ?? '').replace(/\.$/, '').toLowerCase();
      if (!host || !certificates?.some(name => name.toLowerCase() === host)) {
        const note = 'Your Tailscale network has no HTTPS yet. Turn on MagicDNS and HTTPS certificates on this page, then try again';
        return missing('needs_https', note, { actionUrl: PAGES.https, ...(host && { host }) });
      }
      return { state: 'ready', host, addresses: self?.TailscaleIPs ?? [] };
    },

    route: async host => {
      const result = await run(['serve', 'status', '--json'], ASK_TIMEOUT_MS);
      if (result.code !== 0) throw new Error(complaint(result));
      return readRoute(JSON.parse(result.stdout), host);
    },
    setRoute: target => change(['serve', '--bg', '--yes', `--https=${HTTPS_PORT}`, '--set-path=/', target]),
    // The path is named on purpose. Without it everything on the port would go, also what others put there.
    removeRoute: () => change(['serve', `--https=${HTTPS_PORT}`, '--set-path=/', 'off']),
  };
};
