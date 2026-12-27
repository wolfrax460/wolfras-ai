import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { BadRequest } from './chat.js';
import { assertAllowedUrl, safeFetch } from './safefetch.js';

export interface McpTarget {
  url: string;
  token?: string;
}

/** Tests swap this to reach a local server; the app always uses the guarded pair. */
export const network = { check: assertAllowedUrl, fetch: safeFetch };

async function withClient<T>(target: McpTarget, run: (client: Client) => Promise<T>): Promise<T> {
  const url = network.check(target.url);
  const transport = new StreamableHTTPClientTransport(url, {
    fetch: network.fetch,
    requestInit: target.token ? { headers: { authorization: `Bearer ${target.token}` } } : undefined,
  });
  const client = new Client({ name: 'wolfras-ai', version: '1.0.0' });
  try {
    await client.connect(transport, { timeout: 20_000 });
    return await run(client);
  } finally {
    await client.close().catch(() => {});
  }
}

export function readTarget(body: unknown): McpTarget {
  const b = body as { url?: unknown; token?: unknown } | null;
  if (typeof b?.url !== 'string') throw new BadRequest('"url" is required');
  return { url: b.url, token: typeof b.token === 'string' && b.token ? b.token : undefined };
}

export const listTools = (target: McpTarget) =>
  withClient(target, async (client) => {
    const { tools } = await client.listTools(undefined, { timeout: 20_000 });
    return tools.slice(0, 128).map((t) => ({
      name: t.name,
      description: (t.description ?? '').slice(0, 2000),
      inputSchema: t.inputSchema,
    }));
  });

export const callTool = (target: McpTarget, name: string, args: Record<string, unknown>) =>
  withClient(target, async (client) => {
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 60_000 });
    const content = (result.content ?? []) as { type: string; text?: string }[];
    const text = content.map((c) => (c.type === 'text' ? c.text : `[${c.type} content omitted]`)).join('\n');
    return { text: text.slice(0, 50_000), isError: result.isError === true };
  });
