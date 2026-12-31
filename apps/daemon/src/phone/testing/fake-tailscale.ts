/** A PC with Tailscale, without Tailscale: the command as a real program, and the public address as a real HTTPS server. */
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { Platform } from '@orc/contracts';
import { AUTHORITY, CERTIFICATE, CERTIFICATE_KEY } from './certificate.ts';
import { writeState } from './state-file.ts';

export const HOST = 'pc.example.ts.net';
const PROGRAM = 'tailscale (stand-in)';
const SCRIPT = fileURLToPath(new URL('tailscale-cli.ts', import.meta.url));

export interface FakePorts {
  TCP?: Record<string, { HTTPS?: boolean; TCPForward?: string }>;
  Web?: Record<string, { Handlers: Record<string, { Proxy?: string; Path?: string; Text?: string }> }>;
  AllowFunnel?: Record<string, boolean>;
}
export interface FakeState {
  isRunning: boolean;
  backend: 'Running' | 'NeedsLogin' | 'NeedsMachineAuth' | 'Stopped' | 'Starting' | 'NoState';
  host: string;
  hasHttps: boolean;
  config: FakePorts & { Foreground?: Record<string, FakePorts> };
  /** Set: the network doesn't allow `serve` yet, and the command waits for somebody to open this page. */
  consentPage?: string;
  /** Set: `serve` fails with this. */
  refusal?: string;
  hangs?: boolean;
}

export interface FakeTailscale {
  platform: Pick<Platform, 'findProgram' | 'exec'>;
  state(): FakeState;
  set(patch: Partial<FakeState>): void;
  /** Null: not installed. */
  setVersion(version: string | null): void;
  /** What the app asked the command, oldest first. */
  calls(): string[];
  /** The public address, reached on this port of 127.0.0.1. */
  port: number;
  authority: string;
  /** Headers the network adds, such as the mark of Funnel. */
  added: Record<string, string>;
  /** `alert`: no certificate yet, so the handshake is refused. */
  setCertificate(state: 'ready' | 'alert'): void;
  /** Leads the address elsewhere, whatever the stored routes say. */
  divertTo(target: string | null): void;
  stop(): Promise<void>;
}

export const proxied = (target: string, host = HOST): FakePorts => ({
  TCP: { '443': { HTTPS: true } },
  Web: { [`${host}:443`]: { Handlers: { '/': { Proxy: target } } } },
});

export const startFakeTailscale = async (dir: string, real: Platform): Promise<FakeTailscale> => {
  const file = path.join(dir, 'tailscale.json');
  const state = (): FakeState => JSON.parse(readFileSync(file, 'utf8'));
  const set = (patch: Partial<FakeState>): void => writeState(file, { ...(existsSync(file) && state()), ...patch });
  set({ isRunning: true, backend: 'Running', host: HOST, hasHttps: true, config: {} });

  let version: string | null = '1.92.3';
  let certificate: 'ready' | 'alert' = 'ready';
  let diverted: string | null = null;
  const added: Record<string, string> = {};

  /** Like the real proxy: the Host stays, forwarding headers are set anew, and names from outside are dropped. */
  const headersFor = (request: http.IncomingMessage): http.IncomingHttpHeaders => {
    const kept = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !name.startsWith('tailscale-')));
    return { ...kept, 'x-forwarded-for': '100.64.0.7', 'x-forwarded-host': request.headers.host ?? '', 'x-forwarded-proto': 'https', ...added };
  };
  const targetOf = (): URL | null => {
    const { config, host } = state();
    const target = diverted ?? config.Web?.[`${host}:443`]?.Handlers['/']?.Proxy;
    return target ? new URL(target) : null;
  };

  const edge = https.createServer(
    {
      key: CERTIFICATE_KEY,
      cert: CERTIFICATE,
      SNICallback: (_, done) => (certificate === 'ready' ? done(null) : done(new Error('No certificate yet'))),
    },
    (request, response) => {
      const target = targetOf();
      if (!target) return void response.writeHead(404).end();
      const onward = http.request({ host: target.hostname, port: target.port, method: request.method, path: request.url, headers: headersFor(request) }, answer => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      });
      onward.on('error', () => response.writeHead(502).end());
      request.pipe(onward);
    },
  );
  edge.on('tlsClientError', () => {});
  const connections = new Set<net.Socket>();
  edge.on('connection', (socket: net.Socket) => {
    connections.add(socket);
    socket.on('close', () => connections.delete(socket));
  });
  edge.on('upgrade', (request: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    const target = targetOf();
    if (!target) return void socket.destroy();
    const onward = net.connect(Number(target.port), target.hostname, () => {
      const lines = Object.entries(headersFor(request)).map(([name, value]) => `${name}: ${String(value)}`);
      onward.write(`${request.method} ${request.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
      onward.write(head);
      onward.pipe(socket).pipe(onward);
    });
    for (const [one, other] of [[onward, socket], [socket, onward]] as const) {
      one.on('error', () => other.destroy());
      one.on('close', () => other.destroy());
    }
  });
  await new Promise<void>(done => edge.listen(0, '127.0.0.1', done));

  return {
    platform: {
      findProgram: async (name, override) =>
        name !== 'tailscale' ? real.findProgram(name, override) : version === null || override === 'nowhere' ? null : { path: PROGRAM, version, source: 'system' },
      exec: (exe, args, options) =>
        exe === PROGRAM ? real.exec(process.execPath, ['--disable-warning=ExperimentalWarning', SCRIPT, file, ...args], options) : real.exec(exe, args, options),
    },
    state,
    set,
    setVersion: next => void (version = next),
    calls: () => (existsSync(`${file}.calls`) ? readFileSync(`${file}.calls`, 'utf8').trim().split('\n') : []),
    port: (edge.address() as AddressInfo).port,
    authority: AUTHORITY,
    added,
    setCertificate: next => void (certificate = next),
    divertTo: target => void (diverted = target),
    stop: async () => {
      // Also those that became sockets, which the server no longer counts as its own.
      for (const socket of connections) socket.destroy();
      await new Promise(done => edge.close(done));
    },
  };
};
