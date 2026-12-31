import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { isToolName, mayCall, mcpTools, toolNames, type AgentRole, type ToolName } from '@orc/contracts';

export interface ToolCall {
  token: string;
  role: AgentRole;
  name: ToolName;
  input: any;
}

/** A stand-in for the daemon's /mcp. Input that the contracts don't allow is refused before `answer` sees it. */
export const startToolServer = async (roleOf: (token: string) => AgentRole | null, answer: (call: ToolCall) => unknown) => {
  const http = createServer(async (req, res) => {
    const token = req.headers.authorization?.replace('Bearer ', '') ?? '';
    const role = roleOf(token);
    if (!role) {
      res.writeHead(401).end();
      return;
    }
    const server = new Server({ name: 'orc', version: '1' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: toolNames.filter(n => mayCall(role, n)).map(name => ({ name, inputSchema: { type: 'object' as const } })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: input = {} } }) => {
      try {
        if (!isToolName(name) || !mayCall(role, name)) throw new Error('forbidden');
        const result = await answer({ token, role, name, input: mcpTools[name].input.parse(input) });
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text' as const, text: `refused: ${String(error)}` }] };
      }
    });
    const transport = new StreamableHTTPServerTransport({});
    res.on('close', () => void server.close());
    await server.connect(transport as never);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`,
    close: async () => {
      http.closeAllConnections();
      await new Promise(resolve => http.close(resolve));
    },
  };
};
