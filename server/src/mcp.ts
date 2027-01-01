import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { BadRequest } from './chat.js';
import { assertAllowedUrl, safeFetch } from './safefetch.js';

/** A remote server, reached over the network. */
export interface McpRemoteTarget {
  url: string;
  token?: string;
}
/** A server that runs as a local command on this computer (the same trust level as the agent's own tools). */
export interface McpStdioTarget {
  command: string;
  args?: string[];
}
export type McpTarget = McpRemoteTarget | McpStdioTarget;
export const isStdio = (t: McpTarget): t is McpStdioTarget => 'command' in t;

/** Tests swap this to reach a local server; the app always uses the guarded pair. */
export const network = { check: assertAllowedUrl, fetch: safeFetch };

/** A server that only speaks the older HTTP+SSE transport answers a Streamable HTTP request with 404 or 405. */
function looksLikeWrongTransport(error: unknown): boolean {
  const code = (error as { code?: unknown })?.code;
  if (code === 404 || code === 405) return true;
  const message = String((error as Error)?.message ?? '');
  return /404|405|not found/i.test(message);
}

async function withClient<T>(target: McpTarget, run: (client: Client) => Promise<T>): Promise<T> {
  if (isStdio(target)) {
    const client = new Client({ name: 'wolfras-ai', version: '1.0.0' });
    const transport = new StdioClientTransport({ command: target.command, args: target.args ?? [] });
    try {
      await client.connect(transport, { timeout: 20_000 });
      return await run(client);
    } finally {
      await client.close().catch(() => {});
    }
  }
  const url = network.check(target.url);
  const requestInit = target.token ? { headers: { authorization: `Bearer ${target.token}` } } : undefined;
  const client = new Client({ name: 'wolfras-ai', version: '1.0.0' });
  const streamable = new StreamableHTTPClientTransport(url, { fetch: network.fetch, requestInit });
  try {
    await client.connect(streamable, { timeout: 20_000 });
    return await run(client);
  } catch (error) {
    if (!looksLikeWrongTransport(error)) throw error;
    // Many MCP servers (FastMCP, older Python SDKs) still only serve the
    // original HTTP+SSE transport. Streamable HTTP is tried first because
    // it is the current standard; this is the one automatic retry.
    await client.close().catch(() => {});
    const sse = new Client({ name: 'wolfras-ai', version: '1.0.0' });
    const transport = new SSEClientTransport(url, { eventSourceInit: { fetch: network.fetch }, requestInit, fetch: network.fetch });
    await sse.connect(transport, { timeout: 20_000 });
    try {
      return await run(sse);
    } finally {
      await sse.close().catch(() => {});
    }
  } finally {
    await client.close().catch(() => {});
  }
}

/** `allowStdio` is the caller's own admin check: only an admin key may run a local command. */
export function readTarget(body: unknown, allowStdio = false): McpTarget {
  const b = body as { url?: unknown; token?: unknown; command?: unknown; args?: unknown } | null;
  if (typeof b?.command === 'string' && b.command) {
    if (!allowStdio) throw new BadRequest('Only the admin key can use a local command.');
    const args = Array.isArray(b.args) ? b.args.filter((a): a is string => typeof a === 'string') : [];
    return { command: b.command, args };
  }
  if (typeof b?.url !== 'string') throw new BadRequest('"url" or "command" is required');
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
