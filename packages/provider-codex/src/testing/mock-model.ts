import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

type Json = Record<string, any>;

/** What the "model" does next. A string is an answer, an object is a tool call. */
export type Reply = string | { tool: string; namespace?: string; args: Json } | 'usage-limit';

export interface MockModel {
  url: string;
  /** Plays these replies for the next turns, one per request. Afterwards it says "done". */
  script(...replies: Reply[]): void;
  /** Every request of an MCP client: path, method and token. */
  mcp: { path: string; method: string; authorization: string | undefined }[];
  /** What the tools gave back to the model. */
  outputs: string[];
  /** Which model each request asked for. */
  models: string[];
  /** The tools each request offered the model, by name. */
  tools: string[][];
  /** The whole text of each request: everything the model is told. */
  bodies: string[];
  /** What each answer says it used. As at OpenAI, `input` contains the next two. */
  tokens: { input: number; cached: number; written: number; output: number };
  /** A config.toml that sends Codex here, without any account and without OpenAI. */
  config: string;
  close(): Promise<void>;
}

/** Plays both the OpenAI Responses API and our MCP server, on this computer only. */
export const startMockModel = async (): Promise<MockModel> => {
  const mcp: MockModel['mcp'] = [];
  const outputs: string[] = [];
  const models: string[] = [];
  const tools: string[][] = [];
  const bodies: string[] = [];
  const tokens: MockModel['tokens'] = { input: 1, cached: 0, written: 0, output: 1 };
  let replies: Reply[] = [];
  let calls = 0;

  const server = createServer((request, response) => {
    let body = '';
    request.on('data', chunk => (body += chunk));
    request.on('end', () => {
      const path = request.url ?? '';
      const json = (status: number, value: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));

      if (path.startsWith('/mcp')) {
        if (request.method !== 'POST') return response.writeHead(405).end();
        const { id, method, params }: Json = JSON.parse(body);
        mcp.push({ path, method, authorization: request.headers.authorization });
        if (id === undefined) return response.writeHead(202).end();
        const results: Json = {
          initialize: { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'orc', version: '1' } },
          'tools/list': { tools: [{ name: 'get_task', description: 'Get the task', inputSchema: { type: 'object', properties: {} } }] },
          'tools/call': { content: [{ type: 'text', text: 'the task' }] },
        };
        return json(200, { jsonrpc: '2.0', id, result: results[method] ?? {} });
      }
      if (!path.includes('/responses') || request.method !== 'POST') return json(404, {});

      const asked: Json = JSON.parse(body);
      models.push(asked.model);
      tools.push((asked.tools ?? []).map((tool: Json) => tool.name ?? tool.type));
      bodies.push(body);
      for (const item of asked.input ?? []) if (String(item.type).endsWith('_output')) outputs.push(JSON.stringify(item.output));
      const reply = replies.shift() ?? 'done';
      const now = Math.floor(Date.now() / 1000);
      if (reply === 'usage-limit') {
        response.setHeader('x-codex-primary-used-percent', '100');
        response.setHeader('x-codex-primary-window-minutes', '300');
        response.setHeader('x-codex-primary-reset-at', String(now + 3600));
        return json(429, { error: { type: 'usage_limit_reached', message: 'The usage limit has been reached', plan_type: 'plus', resets_at: now + 3600 } });
      }

      const id = `item-${(calls += 1)}`;
      const item =
        typeof reply === 'string'
          ? { type: 'message', role: 'assistant', id, content: [{ type: 'output_text', text: reply }] }
          : { type: 'function_call', id, call_id: `call-${calls}`, name: reply.tool, namespace: reply.namespace, arguments: JSON.stringify(reply.args) };
      const usage = {
        input_tokens: tokens.input,
        input_tokens_details: { cached_tokens: tokens.cached, cache_write_tokens: tokens.written },
        output_tokens: tokens.output,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: tokens.input + tokens.output,
      };
      const events: Json[] = [
        { type: 'response.created', response: { id: 'r1' } },
        { type: 'response.output_item.added', output_index: 0, item: typeof reply === 'string' ? { ...item, content: [] } : item },
        ...(typeof reply === 'string' ? [{ type: 'response.output_text.delta', item_id: id, output_index: 0, content_index: 0, delta: reply }] : []),
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { id: 'r1', usage } },
      ];
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url,
    script: (...next) => (replies = next),
    mcp,
    outputs,
    models,
    tools,
    bodies,
    tokens,
    config: `model_provider = "mock"
model = "gpt-5.5"
cli_auth_credentials_store = "file"
[model_providers.mock]
name = "mock"
base_url = "${url}/v1"
wire_api = "responses"
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
`,
    close: () =>
      new Promise(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
};
