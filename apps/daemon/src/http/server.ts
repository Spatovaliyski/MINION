import cookie from '@fastify/cookie';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyBaseLogger, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { AddressInfo } from 'node:net';
import type { z } from 'zod';
import {
  classifyHost,
  deviceCookie,
  DEVICE_COOKIE_MAX_AGE_SEC,
  ERROR_STATUS,
  EVENTS_PATH,
  HOME_CERTIFICATE_PATH,
  PICTURE_PATH,
  TERMINAL_PATH,
  MAX_VIDEO_BYTES,
  UPLOAD_TIMEOUT_MS,
  VIDEO_CONTENT_TYPE,
  VIDEO_PATH,
  VIDEO_UPLOAD_TIMEOUT_MS,
  videoUploadSchema,
  expectedOrigin,
  MCP_PATH,
  mayUse,
  OrcError,
  routes,
  type ErrorBody,
  type Log,
  type RouteAccess,
  type RouteDef,
  type RouteName,
  type WireErrorCode,
} from '@orc/contracts';
import type { Devices } from '../access/devices.ts';
import type { Core } from '../core.ts';
import { describeError } from '../log.ts';
import type { EventHub } from './events.ts';
import type { Door, Handler, Handlers, Visitor } from './routes.ts';
import type { Pictures } from '../pictures/pictures.ts';
import type { Videos } from '../pictures/videos.ts';
import type { Terminals } from '../terminal/terminals.ts';
import { serveWebApp } from './static.ts';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set for everything except the agents' own route. */
    visitor: Visitor | null;
  }
  interface FastifyContextConfig {
    /** Left out: public, such as the files of the web app. */
    access?: RouteAccess;
  }
}

const MAX_BODY_BYTES = 1024 * 1024;

/** Nothing from elsewhere, no inline script, and no other page may put this one in a frame. */
const contentPolicy = (origin: string): string =>
  [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    // A video that the owner attaches: the page looks through it while it is on its way here.
    "media-src blob:",
    "font-src 'self'",
    // Older Safari versions don't count a socket as 'self'.
    `connect-src 'self' ${origin.replace(/^http/, 'ws')}`,
    "manifest-src 'self'",
    "worker-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');

/** Whoever isn't paired yet has only a short code to send. */
const MAX_PUBLIC_BODY_BYTES = 4096;
/** At a door that strangers in the same network can reach, nobody may keep a connection half open. */
const HANDSHAKE_TIMEOUT_MS = 10_000;
const HEADERS_TIMEOUT_MS = 30_000;

const HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'cache-control': 'no-store',
};

const check = <S extends z.ZodType>(schema: S | undefined, value: unknown, part: string): z.output<S> | undefined => {
  if (!schema) return undefined;
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issues = result.error.issues.map(({ path, message }) => ({ path: path.join('.'), message }));
  const first = issues[0];
  throw new OrcError('invalid', `Invalid ${part}: ${first?.path ? `${first.path}: ` : ''}${first?.message ?? 'unknown problem'}`, issues);
};

const asWireError = (error: unknown): { code: WireErrorCode; message: string; details?: unknown } | null => {
  if (error instanceof OrcError && error.code !== 'offline') return { code: error.code, message: error.message, details: error.details };
  // Fastify's own refusals, such as broken JSON or a body that is too large.
  const { statusCode, message } = error as { statusCode?: number; message?: string };
  if (statusCode !== undefined && statusCode >= 400 && statusCode < 500) return { code: 'invalid', message: message ?? 'Invalid request' };
  return null;
};

/** Fastify and its plugins report what they can't tell the client through this. */
const loggerFor = (log: Log): FastifyBaseLogger => {
  const at = (level: 'warn' | 'error') => (data: unknown, message?: string) => {
    if (typeof data === 'string') return log(level, data);
    const { err, ...rest } = data as { err?: unknown };
    log(level, message ?? 'Web server', { ...rest, ...(err !== undefined && describeError(err)) });
  };
  const nothing = () => {};
  const logger = { level: 'warn', silent: nothing, trace: nothing, debug: nothing, info: nothing, warn: at('warn'), error: at('error'), fatal: at('error') };
  const whole: FastifyBaseLogger = Object.assign(logger, { child: () => whole });
  return whole;
};

export interface ServerParts {
  core: Core;
  devices: Devices;
  handlers: Handlers;
  events: EventHub;
  webDist: string;
  /** Which door this is. Each takes only its own kind of visitor. */
  door: Door;
  /** The names other devices may use here. Left out: the allowed hosts from the settings. */
  hosts?: () => readonly string[];
  /** Speaks HTTPS itself. Left out: plain HTTP, which is only for this PC and for the proxy on it. */
  tls?: { key: string; cert: string };
  pictures: Pick<Pictures, 'file'>;
  videos: Pick<Videos, 'receive'>;
  terminals: Pick<Terminals, 'connect'>;
  /** The certificate of the home network door, for other PCs to trust. Null while there is none. */
  certificate?: () => Buffer | null;
  /** Adds the route for agents, including its rule for who may call it. */
  mcp(app: FastifyInstance): void;
}

export const createServer = async ({ core, devices, handlers, events, pictures, videos, terminals, webDist, door, hosts, tls, certificate, mcp }: ServerParts): Promise<FastifyInstance> => {
  const { store, log } = core;
  const listener = door === 'pc' ? 'local' : 'remote';
  const allowedHosts = hosts ?? (() => store.read.settings().machine.allowedHosts);
  const app: FastifyInstance = Fastify({
    // The types tell HTTP and HTTPS servers apart, but nothing here depends on it.
    ...((tls ? { https: { ...tls, handshakeTimeout: HANDSHAKE_TIMEOUT_MS }, requestTimeout: VIDEO_UPLOAD_TIMEOUT_MS } : {}) as object),
    loggerInstance: loggerFor(log),
    bodyLimit: MAX_BODY_BYTES,
    forceCloseConnections: true,
    exposeHeadRoutes: false,
  });
  // The whole request may take as long as the upload of a video, but its headers may not. Any other has the time of pictures, see below.
  if (tls) app.server.headersTimeout = HEADERS_TIMEOUT_MS;
  await app.register(cookie);
  await app.register(websocket, { options: { maxPayload: 1024, perMessageDeflate: false } });
  // JSON only. A form on another website can send text or form data without asking first, but not JSON.
  app.removeContentTypeParser('text/plain');
  app.decorateRequest('visitor', null);

  const sendError = (reply: FastifyReply, error: unknown, where: string) => {
    let wire = asWireError(error);
    if (!wire) {
      log('error', `Request failed: ${where}`, describeError(error));
      wire = { code: 'internal', message: 'Something went wrong in MINION. The log has the details' };
    }
    return reply
      .code(ERROR_STATUS[wire.code])
      .type('application/json')
      .send({ error: wire } satisfies ErrorBody);
  };

  const admit = (request: FastifyRequest, reply: FastifyReply): Visitor => {
    const { host, origin } = request.headers;
    const arrivedAt = classifyHost(host, allowedHosts(), listener);
    if (!host || arrivedAt !== listener) throw new OrcError('forbidden', 'This address is not allowed. On the computer that runs MINION, open the app from its own link');
    const expected = expectedOrigin(host, arrivedAt);
    reply.header('content-security-policy', contentPolicy(expected));
    const changes = request.method !== 'GET' && request.method !== 'HEAD';
    // Browsers leave Origin out of ordinary reads. For everything else its absence is suspicious.
    if (origin === undefined ? changes || request.ws : origin.toLowerCase() !== expected) {
      throw new OrcError('forbidden', 'This request came from another website');
    }
    // Known only once the server listens, and nothing is asked before.
    const cookieName = deviceCookie((app.server.address() as AddressInfo).port);
    const token = request.cookies[cookieName] ?? null;
    return {
      arrivedAt,
      door,
      address: request.ip,
      isHostAllowed: () => classifyHost(host, allowedHosts(), listener) === listener,
      host: host.toLowerCase(),
      token,
      device: null,
      setToken: value => {
        const options = { httpOnly: true, sameSite: 'strict', path: '/', secure: arrivedAt === 'remote' } as const;
        if (value === null) reply.clearCookie(cookieName, options);
        else reply.setCookie(cookieName, value, { ...options, maxAge: DEVICE_COOKIE_MAX_AGE_SEC });
      },
    };
  };

  app.addHook('onRequest', async (request, reply) => {
    reply.headers(HEADERS);
    if (tls && request.routeOptions.url !== VIDEO_PATH) {
      const late = setTimeout(() => !request.raw.complete && request.raw.socket.destroy(), UPLOAD_TIMEOUT_MS);
      reply.raw.once('close', () => clearTimeout(late));
    }
    // Agents have their own rule and tokens, and the route checks both itself.
    if (request.routeOptions.url === MCP_PATH) return;
    const visitor = admit(request, reply);
    request.visitor = visitor;
    const { access = 'public' } = request.routeOptions.config;
    if (access === 'public') return;
    visitor.device = devices.find(visitor.token);
    // The PC's own cookie never belongs to another name. If it shows up there, somebody has copied it.
    if (listener === 'remote' && visitor.device?.kind === 'local') visitor.device = null;
    if (!visitor.device) throw new OrcError('unauthorized', 'This device is not paired, or its access was removed');
    if (!mayUse(access, visitor.device, visitor.arrivedAt)) throw new OrcError('forbidden', 'This only works on the computer that runs MINION');
  });

  app.setErrorHandler((error, request, reply) => sendError(reply, error, `${request.method} ${request.routeOptions.url ?? ''}`));
  app.setNotFoundHandler((_, reply) => sendError(reply, new OrcError('not_found', 'There is nothing at this address'), ''));

  for (const name of Object.keys(routes) as RouteName[]) {
    const route: RouteDef = routes[name];
    app.route({
      method: route.method,
      url: route.path,
      config: { access: route.access },
      bodyLimit: route.access === 'public' ? MAX_PUBLIC_BODY_BYTES : (route.maxBytes ?? MAX_BODY_BYTES),
      handler: async request => {
        const input = {
          params: check(route.params, request.params, 'address'),
          query: check(route.query, request.query, 'query'),
          body: check(route.body, request.body, 'request'),
        };
        const handler = handlers[name] as Handler<RouteName> | undefined;
        if (!handler) throw new OrcError('unavailable', 'This is not available yet in this version');
        const result = await handler(input as never, request.visitor as Visitor);
        // Drops whatever the contract doesn't name, so a record with a folder or hash in it can't slip out.
        return route.response.parse(result);
      },
    });
  }

  app.route({
    method: 'GET',
    url: EVENTS_PATH,
    config: { access: 'device' },
    websocket: true,
    handler: (socket, request) => events.connect(socket, request.query, request.visitor as Visitor),
  });

  app.route<{ Params: { id: string } }>({
    method: 'GET',
    url: TERMINAL_PATH,
    config: { access: 'local' },
    websocket: true,
    handler: (socket, request) => terminals.connect(socket, request.params.id, request.visitor as Visitor),
  });

  app.get<{ Params: { id: string } }>(PICTURE_PATH, { config: { access: 'device' } }, (request, reply) => {
    const picture = pictures.file(request.params.id);
    if (!picture) return reply.callNotFound();
    // Somebody else's bytes: nothing in them may run, also when they are opened on their own.
    return reply.type(picture.type).header('content-disposition', 'inline').header('content-security-policy', "default-src 'none'; sandbox").send(picture.data);
  });

  // On its own, so that no other route takes a body like this one: it goes to the disk as it comes in, and never into the memory.
  await app.register(async alone => {
    alone.removeAllContentTypeParsers();
    alone.addContentTypeParser(VIDEO_CONTENT_TYPE, (_request, body, done) => done(null, body));
    alone.post<{ Params: { id: string } }>(VIDEO_PATH, { config: { access: 'device' }, bodyLimit: MAX_VIDEO_BYTES }, async request => {
      const length = request.headers['content-length'];
      return videoUploadSchema.parse(await videos.receive(request.params.id, request.raw, length === undefined ? null : Number(length)));
    });
  });

  app.get(HOME_CERTIFICATE_PATH, { config: { access: 'public' } }, (_, reply) => {
    const file = certificate?.();
    if (!file) return reply.callNotFound();
    return reply.type('application/x-x509-ca-cert').header('content-disposition', 'attachment; filename="minion.cer"').send(file);
  });

  mcp(app);
  await serveWebApp(app, webDist);
  return app;
};
