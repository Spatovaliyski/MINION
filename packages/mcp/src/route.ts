import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { APP_NAME, isMcpRequest, MCP_PATH, MCP_SERVER_NAME, OrcError, type Caller, type TeamService } from '@orc/contracts';
import type { FastifyBaseLogger, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { answerTool, listTools } from './tools.ts';

export interface McpRouteOptions {
  team: TeamService;
  /** Bytes. The default holds the largest input a tool schema allows in ordinary text. */
  bodyLimit?: number;
  /** A client that stops sending halfway is disconnected after this long. */
  bodyTimeoutMs?: number;
  /** How long one TeamService.call may take. */
  callTimeoutMs?: number;
}

const BODY_LIMIT = 2 * 1024 * 1024;
const BODY_TIMEOUT_MS = 15_000;
const CALL_TIMEOUT_MS = 45_000;

/** Added by proxies. Agents connect directly, so one of these means the request came from elsewhere. */
const FORWARDED_HEADERS = ['forwarded', 'x-forwarded-for', 'x-forwarded-host'];

const refuse = (reply: FastifyReply, status: number, message: string) =>
  reply.code(status).send({ jsonrpc: '2.0', error: { code: -32000, message }, id: null });

const serverFor = (team: TeamService, caller: Caller, timeoutMs: number, log: FastifyBaseLogger): Server => {
  const server = new Server(
    { name: MCP_SERVER_NAME, version: '1.0.0' },
    {
      capabilities: { tools: {} },
      instructions: `Team tools of ${APP_NAME}. No tool waits for a person or another agent.`,
    },
  );
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: listTools(team, caller) }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { requestId }): Promise<CallToolResult> => {
    try {
      const { text, pictures } = await answerTool({ team, caller, name: params.name, args: params.arguments, requestId, timeoutMs });
      return { content: [{ type: 'text', text }, ...pictures.map(data => ({ type: 'image' as const, data, mimeType: 'image/jpeg' }))] };
    } catch (error) {
      // A tool result, not a protocol error, so that the agent reads it and can correct itself.
      if (error instanceof OrcError) {
        return { isError: true, content: [{ type: 'text', text: `${error.code}: ${error.message}` }] };
      }
      log.error({ err: error, sessionId: caller.sessionId }, 'A team tool failed');
      return { isError: true, content: [{ type: 'text', text: `internal: ${APP_NAME} failed to run this tool.` }] };
    }
  });
  return server;
};

/**
 * `POST /mcp`, the agents' only way to the team. Register it encapsulated (plain `register`):
 * its hooks and error handler are for this route alone. App-wide device-cookie, Host or Origin
 * checks must skip MCP_PATH, which has its own rule.
 *
 * The transport is stateless: every request is authenticated and served on its own, so there
 * is no MCP session that a vanished client could leave behind.
 */
export const mcpRoute: FastifyPluginAsync<McpRouteOptions> = async (app, options) => {
  const { team, bodyLimit = BODY_LIMIT, bodyTimeoutMs = BODY_TIMEOUT_MS, callTimeoutMs = CALL_TIMEOUT_MS } = options;
  const callers = new WeakMap<FastifyRequest, Caller>();
  const bodyTimers = new WeakMap<FastifyRequest, NodeJS.Timeout>();

  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    const status = error.statusCode ?? 500;
    if (status < 500) return refuse(reply, status, error.message);
    request.log.error({ err: error }, 'The MCP route failed');
    return refuse(reply, status, `${APP_NAME} failed to handle this request.`);
  });

  // Before the body is read: a stranger gets no work done and no memory used.
  app.addHook('onRequest', async (request, reply) => {
    const { headers } = request;
    if (!isMcpRequest(headers) || FORWARDED_HEADERS.some(name => headers[name] !== undefined)) {
      return refuse(reply, 403, 'This address is only for agents on this computer.');
    }
    const token = /^Bearer +(\S+)$/i.exec(headers.authorization ?? '')?.[1];
    const caller = token ? team.authenticate(token) : null;
    if (!caller) {
      reply.header('www-authenticate', 'Bearer');
      return refuse(reply, 401, 'Unknown token, or its turn has ended.');
    }
    // There is no stream to open and no session to delete. Answered here, before Fastify
    // tries to parse a body these requests don't have.
    if (request.method !== 'POST') return refuse(reply.header('allow', 'POST'), 405, 'Use POST.');
    callers.set(request, caller);
    const timer = setTimeout(() => request.raw.destroy(), bodyTimeoutMs);
    bodyTimers.set(request, timer);
    reply.raw.once('close', () => clearTimeout(timer));
  });
  app.addHook('preHandler', async request => clearTimeout(bodyTimers.get(request)));

  app.post(MCP_PATH, { bodyLimit }, async (request, reply) => {
    const server = serverFor(team, callers.get(request)!, callTimeoutMs, request.log);
    // No session ids, and one JSON answer per request instead of an event stream.
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    reply.hijack();
    reply.raw.once('close', () => void server.close().catch(() => undefined));
    try {
      // The SDK's own types don't satisfy its Transport interface under strict optional checks.
      await server.connect(transport as Parameters<Server['connect']>[0]);
      await transport.handleRequest(request.raw, reply.raw, request.body);
    } catch (error) {
      // The reply is hijacked, so the error handler can't answer any more.
      request.log.error({ err: error }, 'The MCP transport failed');
      reply.raw.destroy();
    }
  });

  // Declared so that the hook above answers these instead of a 404.
  app.route({
    method: ['GET', 'PUT', 'PATCH', 'DELETE'],
    url: MCP_PATH,
    exposeHeadRoute: false,
    handler: async () => undefined, // never reached
  });
};
