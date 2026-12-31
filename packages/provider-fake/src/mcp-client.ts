import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export interface McpCallResult {
  ok: boolean;
  /** Parsed when the server answered with JSON, else the text. */
  value: unknown;
}

export interface McpSession {
  tools(): Promise<string[]>;
  call(tool: string, input: Record<string, unknown>): Promise<McpCallResult>;
  /** Never rejects. */
  close(): Promise<void>;
}

const abortable = <T>(promise: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

export const openMcp = async (
  server: { url: string; token: string },
  signal: AbortSignal,
  timeoutMs: number,
): Promise<McpSession> => {
  const transport = new StreamableHTTPClientTransport(new URL(server.url), {
    requestInit: { headers: { Authorization: `Bearer ${server.token}` } },
  });
  const client = new Client({ name: 'orc-provider-fake', version: '1.0.0' });
  const close = () => client.close().catch(() => undefined);
  const options = { signal, timeout: timeoutMs };
  try {
    await abortable(client.connect(transport, options), signal);
  } catch (error) {
    await close();
    throw error;
  }
  return {
    close,
    tools: async () => (await abortable(client.listTools(undefined, options), signal)).tools.map(t => t.name),
    call: async (tool, input) => {
      const result = await abortable(client.callTool({ name: tool, arguments: input }, undefined, options), signal);
      const content = result.content as { type: string; text?: string }[];
      const text = content.map(part => part.text ?? '').join('');
      return { ok: result.isError !== true, value: parse(text) };
    },
  };
};
