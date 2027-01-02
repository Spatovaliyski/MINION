import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { DEVICE_COOKIE, LOCAL_HOST_NAME, NOTE_MAX_CHARS, OrcError, type Caller, type TeamService, type ToolName } from '@orc/contracts';
import { mcpTools, toolNames } from '@orc/contracts';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { isReadTool, mcpRoute, type McpRouteOptions } from './index.ts';

const lead: Caller = { sessionId: 's-lead', turnId: 'turn-lead', projectId: 'p1', taskId: null, role: 'lead' };
const worker: Caller = { sessionId: 's-work', turnId: 'turn-work', projectId: 'p1', taskId: 't1', role: 'worker' };
const other: Caller = { sessionId: 's-work2', turnId: 'turn-work2', projectId: 'p1', taskId: 't2', role: 'worker' };
const TOKENS: Record<string, Caller> = { 'lead-token': lead, 'worker-token': worker, 'other-token': other };

interface Recorded {
  caller: Caller;
  name: ToolName;
  input: unknown;
  key: string;
}

const fakeTeam = (handle: (call: Recorded) => unknown = call => ({ tool: call.name, task: call.caller.taskId })) => {
  const calls: Recorded[] = [];
  const results = new Map<string, unknown>();
  const tokens = new Map(Object.entries(TOKENS));
  const team: TeamService = {
    authenticate: token => tokens.get(token) ?? null,
    tools: caller => toolNames.filter(name => (mcpTools[name].roles as readonly string[]).includes(caller.role)),
    call: async (caller, name, input, key) => {
      if (results.has(key)) return results.get(key);
      const call = { caller, name, input, key };
      calls.push(call);
      const result = await handle(call);
      results.set(key, result);
      return result;
    },
  };
  return { team, calls, tokens };
};

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const start = async (team: TeamService, options: Omit<McpRouteOptions, 'team'> = {}) => {
  const app: FastifyInstance = Fastify({ forceCloseConnections: true });
  await app.register(mcpRoute, { team, ...options });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const address = app.server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return { app, port: address.port, url: `http://127.0.0.1:${address.port}/mcp` };
};

const TIMEOUT = { timeout: 5000 };

const connectClient = async (url: string, token: string) => {
  const client = new Client({ name: 'test', version: '1.0.0' });
  cleanups.push(() => client.close());
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
    TIMEOUT,
  );
  const call = async (name: string, input?: Record<string, unknown>) => {
    const result = await client.callTool({ name, ...(input ? { arguments: input } : {}) }, undefined, TIMEOUT);
    const text = (result.content as { text: string }[]).map(part => part.text).join('');
    return { isError: result.isError === true, text };
  };
  return { client, call };
};

it('gives pictures beside the text, and only those of a page or a video', async () => {
  const { team } = fakeTeam(({ name }) => ({ title: 'Shop', pictures: ['AAAA', 'BBBB'], name }));
  const { url } = await start(team);
  const { client } = await connectClient(url, 'worker-token');
  const look = await client.callTool({ name: 'look_at_page', arguments: { address: 'localhost:1' } }, undefined, TIMEOUT);
  expect(look.content).toEqual([{ type: 'text', text: JSON.stringify({ title: 'Shop', name: 'look_at_page' }) }, ...['AAAA', 'BBBB'].map(data => ({ type: 'image', data, mimeType: 'image/jpeg' }))]);
  const other = await client.callTool({ name: 'get_task', arguments: {} }, undefined, TIMEOUT);
  expect(other.content).toHaveLength(1);
});

const rpc = (method: string, params: unknown = {}, id: number | string = 1) => JSON.stringify({ jsonrpc: '2.0', id, method, params });
const toolsCall = (name: string, args: unknown, id: number | string = 1) => rpc('tools/call', { name, arguments: args }, id);

/** node:http, because fetch doesn't let a test choose the Host header. */
const send = (
  port: number,
  { method = 'POST', headers = {}, body = rpc('tools/list') as string | undefined, token = 'worker-token' as string | null } = {},
) =>
  new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/mcp',
        method,
        timeout: 5000,
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
          ...headers,
        },
      },
      res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', chunk => (text += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text, headers: res.headers }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(method === 'GET' ? undefined : body);
  });

describe('who gets in', () => {
  it('refuses a wrong token, no token, and another scheme', async () => {
    const { team, calls } = fakeTeam();
    const { port, url } = await start(team);
    await expect(connectClient(url, 'wrong-token')).rejects.toThrow(/token/i);
    for (const headers of [{}, { authorization: 'Basic worker-token' }, { authorization: 'Bearer' }]) {
      const response = await send(port, { token: null, headers, body: toolsCall('report_progress', { text: 'x' }) });
      expect(response.status).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer');
    }
    expect(calls).toEqual([]);
  });

  it('ignores the browser cookie, whatever it holds', async () => {
    const { team } = fakeTeam();
    const { port } = await start(team);
    const response = await send(port, { token: null, headers: { cookie: `${DEVICE_COOKIE}=worker-token` } });
    expect(response.status).toBe(401);
  });

  it('asks again on every request, so a token stops working when its turn ends', async () => {
    const { team, tokens } = fakeTeam();
    const { url } = await start(team);
    const { call } = await connectClient(url, 'worker-token');
    expect((await call('report_progress', { text: 'a' })).isError).toBe(false);
    tokens.delete('worker-token');
    await expect(call('report_progress', { text: 'b' })).rejects.toThrow(/token/i);
  });

  it.each<[string, Record<string, string>]>([
    ['another host name', { host: LOCAL_HOST_NAME }],
    ['localhost', { host: 'localhost:4319' }],
    ['a private-network name', { host: 'pc.example.ts.net' }],
    ['any Origin', { origin: 'http://127.0.0.1' }],
    ['the null Origin', { origin: 'null' }],
    ['a proxy that forwarded it', { 'x-forwarded-for': '100.64.0.2' }],
    ['a standard forwarded header', { forwarded: 'for=100.64.0.2' }],
  ])('refuses %s, even with a good token', async (_, headers) => {
    const { team } = fakeTeam();
    const { port } = await start(team);
    expect((await send(port, { headers })).status).toBe(403);
  });

  it('does not say who it is when the token is checked and fails inside', async () => {
    const { team } = fakeTeam();
    team.authenticate = () => {
      throw new Error('database at C:/secret is gone');
    };
    const { port } = await start(team);
    const response = await send(port);
    expect(response.status).toBe(500);
    expect(response.body).not.toContain('secret');
  });
});

describe('tools', () => {
  it('lists what the role can use, with descriptions and strict schemas', async () => {
    const { team } = fakeTeam();
    const { url } = await start(team);
    const asLead = (await (await connectClient(url, 'lead-token')).client.listTools(undefined, TIMEOUT)).tools;
    const asWorker = (await (await connectClient(url, 'worker-token')).client.listTools(undefined, TIMEOUT)).tools;
    expect(asLead.map(t => t.name).sort()).toEqual(team.tools(lead).sort());
    expect(asWorker.map(t => t.name).sort()).toEqual(team.tools(worker).sort());
    expect(asWorker.map(t => t.name)).not.toContain('create_task');
    for (const tool of [...asLead, ...asWorker]) {
      expect(tool.description).toBe(mcpTools[tool.name as ToolName].description);
      expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
    }
    const create = asLead.find(t => t.name === 'create_task')!;
    expect(create.inputSchema.required).toEqual(['title', 'brief', 'acceptance', 'role']);
  });

  it('leaves out what the service says is not available, and what the role may never call', async () => {
    const { team, calls } = fakeTeam();
    team.tools = () => ['report_progress', 'create_task'];
    const { url } = await start(team);
    const { client, call } = await connectClient(url, 'worker-token');
    expect((await client.listTools(undefined, TIMEOUT)).tools.map(t => t.name)).toEqual(['report_progress']);
    expect((await call('search_project', { query: 'x' })).text).toMatch(/^forbidden: .*report_progress/);
    expect(calls).toEqual([]);
  });

  it('refuses a worker calling a lead tool', async () => {
    const { team, calls } = fakeTeam();
    const { url } = await start(team);
    const { call } = await connectClient(url, 'worker-token');
    const result = await call('create_task', { title: 't', brief: 'b', acceptance: 'a', role: 'coder' });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^forbidden: .*create_task/);
    expect(calls).toEqual([]);
  });

  it('names an unknown tool', async () => {
    const { team } = fakeTeam();
    const { url } = await start(team);
    const { call } = await connectClient(url, 'worker-token');
    const result = await call('constructor', {});
    expect(result).toMatchObject({ isError: true });
    expect(result.text).toMatch(/^not_found: /);
  });

  it('hands over parsed input and returns the result as JSON', async () => {
    const { team, calls } = fakeTeam(() => ({ id: 't9' }));
    const { url } = await start(team);
    const { call } = await connectClient(url, 'lead-token');
    expect(await call('get_board')).toEqual({ isError: false, text: '{"id":"t9"}' });
    expect(calls[0]).toMatchObject({ caller: lead, name: 'get_board', input: {} });
  });

  it('says which argument is wrong', async () => {
    const { team, calls } = fakeTeam();
    const { url } = await start(team);
    const { call } = await connectClient(url, 'lead-token');
    const result = await call('create_task', { title: ' ', brief: 'b', acceptence: 'a', role: 'lead' });
    expect(result.isError).toBe(true);
    for (const part of ['invalid:', 'title', 'acceptance', 'acceptence', 'role']) expect(result.text).toContain(part);
    expect((await call('update_task', { taskId: 't1' })).text).toContain('Name at least one change');
    expect(calls).toEqual([]);
  });

  it('passes an OrcError to the agent and hides everything else', async () => {
    const { team } = fakeTeam(call => {
      if (call.name === 'get_task') throw new OrcError('not_found', 'No task t9 in this project', { secret: 'details' });
      throw new Error('SQLITE_BUSY in C:/private');
    });
    const { url } = await start(team);
    const { call } = await connectClient(url, 'worker-token');
    expect(await call('get_task', {})).toEqual({ isError: true, text: 'not_found: No task t9 in this project' });
    const internal = await call('report_progress', { text: 'x' });
    expect(internal.isError).toBe(true);
    expect(internal.text).toMatch(/^internal: /);
    expect(internal.text).not.toContain('private');
  });

  it('gives up on a call that does not come back, without claiming that nothing happened', async () => {
    const { team } = fakeTeam(() => new Promise(() => undefined));
    const { url } = await start(team, { callTimeoutMs: 50 });
    const { call } = await connectClient(url, 'worker-token');
    const result = await call('report_progress', { text: 'x' });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^unavailable: .*may still/);
  });
});

describe('notes', () => {
  it.each(['lead-token', 'worker-token'])('offers saving and searching with %s, and says what belongs in a note', async token => {
    const { team } = fakeTeam();
    const { url } = await start(team);
    const { tools } = await (await connectClient(url, token)).client.listTools(undefined, TIMEOUT);
    const save = tools.find(tool => tool.name === 'save_note')!;
    expect(save.description).toMatch(/later sessions/);
    expect(save.annotations?.readOnlyHint).toBeUndefined();
    expect(save.inputSchema.required).toEqual(['text']);
    // An agent can't learn from the schema alone that a note for all projects is only a proposal.
    for (const field of ['text', 'replaces', 'everywhere']) expect(save.inputSchema.properties![field]).toHaveProperty('description');
    const search = tools.find(tool => tool.name === 'search_notes')!;
    expect(search.annotations?.readOnlyHint).toBe(true);
    expect(search.inputSchema.required).toEqual(['query']);
  });

  it('hands over a note, and refuses a blank, oversized or signed one', async () => {
    const { team, calls } = fakeTeam(() => ({ id: 'n1' }));
    const { url } = await start(team);
    const { call } = await connectClient(url, 'worker-token');
    const input = { text: 'Суми в центове', replaces: 'n0', everywhere: true };
    expect(await call('save_note', input)).toEqual({ isError: false, text: '{"id":"n1"}' });
    expect(calls).toMatchObject([{ caller: worker, name: 'save_note', input }]);
    for (const wrong of [{ text: ' ' }, { text: 'x'.repeat(NOTE_MAX_CHARS + 1) }, { text: 'x', everywhere: false }, { text: 'x', author: 'owner' }, { text: 'x', pinned: true }]) {
      expect((await call('save_note', wrong)).text).toMatch(/^invalid: /);
    }
    expect((await call('search_notes', { query: 'x', limit: 21 })).text).toMatch(/^invalid: .*limit/);
    expect(calls).toHaveLength(1);
  });
});

describe('idempotency', () => {
  it('gives a repeated request the same key, also after a new connection', async () => {
    const { team, calls } = fakeTeam(() => ({ n: calls.length }));
    const { port, url } = await start(team);
    const first = await (await connectClient(url, 'worker-token')).call('report_progress', { text: 'same' });
    const again = await (await connectClient(url, 'worker-token')).call('report_progress', { text: 'same' });
    expect(again).toEqual(first);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.key).toContain('turn-work');
    expect(calls[0]!.key).toContain('report_progress');

    // Argument order is not a different call.
    const a = await send(port, { body: toolsCall('save_note', { text: 'n', replaces: 'n1' }, 7) });
    const b = await send(port, { body: toolsCall('save_note', { replaces: 'n1', text: 'n' }, 7) });
    expect(b.body).toBe(a.body);
    expect(calls).toHaveLength(2);
  });

  it('answers a repeated read afresh, even from a service that stores every result', async () => {
    let n = 0;
    const { team, calls } = fakeTeam(() => ({ n: ++n }));
    const { port } = await start(team);
    const reads: [ToolName, unknown][] = [
      ['get_board', {}],
      ['get_task', { taskId: 't1' }],
      ['get_diff', { taskId: 't1' }],
      ['search_project', { query: 'q' }],
      ['search_notes', { query: 'q' }],
      ['see_video', { video: 'v1' }],
    ];
    // A Manager has no look_at_page.
    expect(toolNames.filter(isReadTool).sort()).toEqual([...reads.map(([name]) => name), 'look_at_page'].sort());
    for (const [name, input] of reads) {
      const first = await send(port, { token: 'lead-token', body: toolsCall(name, input, 1) });
      const again = await send(port, { token: 'lead-token', body: toolsCall(name, input, 1) });
      expect(again.body).not.toBe(first.body);
    }
    expect(calls).toHaveLength(reads.length * 2);
    expect(calls.every(call => call.key.startsWith(`turn-lead:${call.name}:`))).toBe(true);
  });

  it('gives another turn, request id, tool or input another key', async () => {
    const { team, calls } = fakeTeam();
    const { port } = await start(team);
    const post = (body: string, token = 'worker-token') => send(port, { body, token });
    await post(toolsCall('report_progress', { text: 'x' }, 1));
    await post(toolsCall('report_progress', { text: 'x' }, 1), 'other-token');
    await post(toolsCall('report_progress', { text: 'x' }, 2));
    await post(toolsCall('report_progress', { text: 'x' }, '1'));
    await post(toolsCall('submit_result', { summary: 'x' }, 1));
    await post(toolsCall('report_progress', { text: 'y' }, 1));
    expect(new Set(calls.map(c => c.key)).size).toBe(6);
  });

  it('keeps two calls of one connection apart', async () => {
    const { team, calls } = fakeTeam();
    const { url } = await start(team);
    const { call } = await connectClient(url, 'worker-token');
    await call('report_progress', { text: 'same' });
    await call('report_progress', { text: 'same' });
    expect(calls).toHaveLength(2);
  });
});

describe('connections', () => {
  it('answers parallel calls from two sessions, each as its own caller', async () => {
    let waiting: (() => void)[] = [];
    // No call returns until both sessions' calls are inside, so they really overlap.
    const { team } = fakeTeam(
      call =>
        new Promise(resolve => {
          waiting.push(() => resolve({ task: call.caller.taskId, input: call.input }));
          if (waiting.length === 10) for (const release of waiting.splice(0)) release();
        }),
    );
    const { url } = await start(team);
    const [a, b] = await Promise.all([connectClient(url, 'worker-token'), connectClient(url, 'other-token')]);
    const results = await Promise.all(
      [a, b].flatMap((session, s) => [0, 1, 2, 3, 4].map(n => session.call('report_progress', { text: `${s}-${n}` }))),
    );
    expect(results.map(r => JSON.parse(r.text))).toEqual(
      [0, 1].flatMap(s => [0, 1, 2, 3, 4].map(n => ({ task: s ? 't2' : 't1', input: { text: `${s}-${n}` } }))),
    );
    waiting = [];
  });

  it('keeps no MCP session and offers no stream', async () => {
    const { team } = fakeTeam();
    const { port } = await start(team);
    const init = await send(port, {
      body: rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }),
    });
    expect(init.status).toBe(200);
    expect(init.headers['mcp-session-id']).toBeUndefined();
    for (const method of ['GET', 'DELETE']) {
      const response = await send(port, { method, body: undefined });
      expect(response.status).toBe(405);
      expect(response.headers.allow).toBe('POST');
    }
    expect((await send(port, { method: 'GET', token: null })).status).toBe(401);
  });

  it('refuses a body that is too large or not JSON', async () => {
    const { team, calls } = fakeTeam();
    const { port } = await start(team, { bodyLimit: 2000 });
    const large = await send(port, { body: toolsCall('report_progress', { text: 'x'.repeat(3000) }) });
    expect(large.status).toBe(413);
    const broken = await send(port, { body: '{"jsonrpc":' });
    expect(broken.status).toBe(400);
    expect(JSON.parse(broken.body)).toMatchObject({ jsonrpc: '2.0', id: null });
    expect(calls).toEqual([]);
  });

  it('accepts the largest handoff the schema allows by default', async () => {
    const { team, calls } = fakeTeam();
    const { url } = await start(team);
    const { call } = await connectClient(url, 'worker-token');
    const lines = Array.from({ length: 50 }, () => 'é'.repeat(2000));
    const input = { goal: 'g', decisions: lines, done: lines, checks: lines, remaining: lines, risks: lines };
    expect((await call('save_handoff', input)).isError).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('drops a connection whose body never arrives', async () => {
    const { team } = fakeTeam();
    const { port } = await start(team, { bodyTimeoutMs: 100 });
    const socket = connect(port, '127.0.0.1');
    cleanups.push(() => socket.destroy());
    const closed = new Promise<void>(resolve => socket.on('close', () => resolve()));
    socket.on('error', () => undefined);
    socket.resume();
    socket.write(
      `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer worker-token\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{`,
    );
    await closed;
  }, 5000);

  it('lets a slow call finish after the body deadline', async () => {
    const { team } = fakeTeam(() => new Promise(resolve => setTimeout(resolve, 150, 'done')));
    const { url } = await start(team, { bodyTimeoutMs: 50 });
    const { call } = await connectClient(url, 'worker-token');
    expect(await call('report_progress', { text: 'x' })).toEqual({ isError: false, text: '"done"' });
  });
});
