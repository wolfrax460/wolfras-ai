/** Tools the model can call: three that run in the browser, plus the user's MCP servers. */
import { agentCall, agentTools, mcpCall, mcpTools } from './api';
import { allMessages, listConversations } from './db';
import type { Settings } from './types';

export interface Tool {
  definition: { type: 'function'; function: { name: string; description: string; parameters: object } };
  run: (args: Record<string, unknown>, signal: AbortSignal) => Promise<string>;
}

const define = (name: string, description: string, properties: object, required: string[], run: Tool['run']): Tool => ({
  definition: { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } },
  run,
});

export function runJavaScript(code: string, signal: AbortSignal): Promise<string> {
  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.sandbox.add('allow-scripts');
    frame.style.display = 'none';
    const finish = (result: string) => {
      clearTimeout(timer);
      removeEventListener('message', onMessage);
      signal.removeEventListener('abort', onAbort);
      frame.remove();
      resolve(result);
    };
    const onMessage = (e: MessageEvent<{ ready?: boolean; result?: string }>) => {
      if (e.source !== frame.contentWindow) return;
      // The frame has an opaque origin, so '*' is the only usable target.
      if (e.data.ready) frame.contentWindow?.postMessage({ code }, '*');
      else if (typeof e.data.result === 'string') finish(e.data.result);
    };
    const onAbort = () => finish('Error: cancelled');
    const timer = setTimeout(() => finish('Error: the sandbox did not answer'), 8000);
    addEventListener('message', onMessage);
    signal.addEventListener('abort', onAbort, { once: true });
    frame.src = '/sandbox.html';
    document.body.append(frame);
  });
}

async function searchChats(query: string): Promise<string> {
  const needle = query.toLowerCase().trim();
  if (!needle) return 'Empty query';
  const titles = new Map((await listConversations()).map((c) => [c.id, c.title]));
  const hits = (await allMessages())
    .filter((m) => m.role !== 'tool' && m.content.toLowerCase().includes(needle))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 8)
    .map((m) => {
      const at = m.content.toLowerCase().indexOf(needle);
      return `[${titles.get(m.conversationId) ?? 'chat'}] ${m.role}: ${m.content.slice(Math.max(0, at - 100), at + 200)}`;
    });
  return hits.join('\n---\n') || 'No matches';
}

export const BUILTINS: Tool[] = [
  define('current_time', "Get the current date, time and time zone on the user's device.", {}, [], async () => {
    const now = new Date();
    return `${now.toString()} (ISO ${now.toISOString()})`;
  }),
  define(
    'run_javascript',
    'Run JavaScript in an isolated sandbox with no network or page access. Returns console output and the value of the last expression.',
    { code: { type: 'string' } },
    ['code'],
    (args, signal) => runJavaScript(String(args.code ?? ''), signal),
  ),
  define('search_chats', "Search the user's saved conversations for a phrase.", { query: { type: 'string' } }, ['query'], (args) =>
    searchChats(String(args.query ?? '')),
  ),
];

/** The server's web, browser, file and code tools. Acting on the outside world asks first. */
async function serverTools(key: string): Promise<Tool[]> {
  return (await agentTools(key)).tools.map((definition) => ({
    definition,
    run: async (args, signal) => {
      const { name } = definition.function;
      let out = await agentCall(key, name, args, false, signal);
      if (out.needsApproval) {
        if (!confirm(`Allow the AI to do this?\n\n${name}\n${JSON.stringify(args, null, 2).slice(0, 1500)}`)) {
          return 'The user said no. Do not try this again unless they ask.';
        }
        out = await agentCall(key, name, args, true, signal);
      }
      return out.text ?? '';
    },
  }));
}

export async function gatherTools(settings: Settings, agent = false): Promise<{ tools: Tool[]; failed: string[] }> {
  const tools = [...BUILTINS];
  const failed: string[] = [];
  if (agent && settings.agentTools) {
    try {
      tools.push(...(await serverTools(settings.apiKey)));
    } catch {
      failed.push('agent tools');
    }
  }
  const names = new Set(tools.map((t) => t.definition.function.name));
  await Promise.all(
    settings.mcpServers
      .filter((s) => s.enabled)
      .map(async (server) => {
        try {
          for (const remote of (await mcpTools(settings.apiKey, server)).tools) {
            const base = remote.name.replace(/[^\w-]/g, '_').slice(0, 56);
            let name = base;
            for (let i = 2; names.has(name); i++) name = `${base}_${i}`;
            names.add(name);
            tools.push({
              definition: { type: 'function', function: { name, description: remote.description, parameters: remote.inputSchema } },
              run: async (args, signal) => {
                const out = await mcpCall(settings.apiKey, server, remote.name, args, signal);
                return out.isError ? `Error: ${out.text}` : out.text;
              },
            });
          }
        } catch {
          failed.push(server.name);
        }
      }),
  );
  return { tools, failed };
}
