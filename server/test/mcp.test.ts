import { createServer } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { callTool, listTools, network } from '../src/mcp.js';

const http = createServer(async (req, res) => {
  const mcp = new McpServer({ name: 'test', version: '1' });
  mcp.registerTool('add', { description: 'Adds', inputSchema: { a: z.number(), b: z.number() } }, async ({ a, b }) => ({
    content: [{ type: 'text', text: String(a + b) }],
  }));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await mcp.connect(transport);
  await transport.handleRequest(req, res);
});
let url: string;
const guarded = { ...network };

beforeAll(async () => {
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`;
});
afterAll(() => {
  Object.assign(network, guarded);
  http.close();
});

describe('MCP client', () => {
  it('refuses a local server with the real network rules', async () => {
    await expect(listTools({ url })).rejects.toThrow('public internet');
  });
  it('lists and calls tools over Streamable HTTP', async () => {
    Object.assign(network, { check: (u: string | URL) => new URL(u), fetch: globalThis.fetch });
    expect((await listTools({ url })).map((t) => t.name)).toEqual(['add']);
    expect(await callTool({ url }, 'add', { a: 2, b: 3 })).toEqual({ text: '5', isError: false });
  });
});
