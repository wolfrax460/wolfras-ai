/** Tools the model can call: three that run in the browser, plus the user's MCP servers. */
import { agentCall, agentTools, mcpCall, mcpTools, type Answer } from './api';
import * as approval from './approval';
import { allMessages, listConversations } from './db';
import type { Settings } from './types';

export interface Tool {
  definition: { type: 'function'; function: { name: string; description: string; parameters: object } };
  run: (args: Record<string, unknown>, signal: AbortSignal, attach?: (out: { image?: string; media?: { path: string; folder?: string }[] }) => void) => Promise<string>;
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
async function serverTools(key: string, mode: Settings['permissionMode'], folder?: string, chat?: approval.Approval['chat']): Promise<Tool[]> {
  return (await agentTools(key)).tools.map((definition) => ({
    definition,
    run: async (args, signal, attach) => {
      const { name } = definition.function;
      let out = await agentCall(key, name, args, false, signal, folder);
      if (out.needsApproval) {
        const allowed = mode === 'bypass' || (mode === 'auto' && out.sandboxed) || (mode === 'edits' && out.edit);
        if (!allowed && !(await approval.ask({ name, args, sandboxed: !!out.sandboxed, chat }, signal))) {
          return 'The user said no. Do not try this again unless they ask.';
        }
        out = await agentCall(key, name, args, true, signal, folder);
      }
      if (out.image || out.files) attach?.({ image: out.image, media: out.files?.map((path) => ({ path, folder })) });
      return out.text ?? '';
    },
  }));
}

const todoTool = define(
  'todo_write',
  'Replace your task list for this piece of work. Call it again as steps finish.',
  { todos: { type: 'array', items: { type: 'object', properties: { task: { type: 'string' }, done: { type: 'boolean' } }, required: ['task', 'done'] } } },
  ['todos'],
  async (args) => {
    const todos = Array.isArray(args.todos) ? (args.todos as { task?: unknown; done?: unknown }[]) : [];
    return todos.map((t) => `${t.done ? '[x]' : '[ ]'} ${String(t.task)}`).join('\n') || 'Empty list';
  },
);

/** What plan mode may use: nothing that changes anything. */
export const READ_ONLY = new Set([
  'current_time', 'search_chats', 'web_search', 'fetch_page', 'browser_open', 'browser_read', 'browser_scroll', 'browser_wait', 'browser_screenshot', 'view_image', 'show_file',
  'list_files', 'search_files', 'read_file', 'command_output', 'todo_write',
]);

export async function gatherTools(settings: Settings, agent = false, folder?: string, chat?: approval.Approval['chat']): Promise<{ tools: Tool[]; failed: string[] }> {
  const tools = [...BUILTINS];
  const failed: string[] = [];
  if (agent && settings.agentTools) {
    try {
      tools.push(...(await serverTools(settings.apiKey, settings.permissionMode, folder, chat)), todoTool);
    } catch (error) {
      failed.push(`agent tools (${(error as Error).message})`);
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
        } catch (error) {
          failed.push(`${server.name} (${(error as Error).message})`);
        }
      }),
  );
  const allowed = agent && settings.permissionMode === 'plan' ? tools.filter((t) => READ_ONLY.has(t.definition.function.name)) : tools;
  return { tools: allowed, failed };
}

/** A helper with its own empty context: it does one job and returns only the result. */
export function taskTool(ask: (messages: object[], tools: object[], signal: AbortSignal) => Promise<Answer>, tools: Tool[]): Tool {
  return define(
    'task',
    'Give a self-contained job to a helper agent with a fresh context, to keep this chat small. Describe everything it needs.',
    { description: { type: 'string' } },
    ['description'],
    async (args, signal) => {
      const messages: object[] = [{ role: 'user', content: String(args.description ?? '') }];
      for (;;) {
        signal.throwIfAborted();
        const answer = await ask(messages, tools.map((t) => t.definition), signal);
        if (!answer.tool_calls?.length) return answer.content || '(the helper returned nothing)';
        messages.push({ role: 'assistant', content: answer.content ?? '', tool_calls: answer.tool_calls });
        for (const call of answer.tool_calls) {
          let content: string;
          try {
            const tool = tools.find((t) => t.definition.function.name === call.function.name);
            if (!tool) throw new Error('Unknown tool');
            content = await tool.run(JSON.parse(call.function.arguments || '{}'), signal);
          } catch (error) {
            content = `Error: ${(error as Error).message}`;
          }
          messages.push({ role: 'tool', tool_call_id: call.id, content });
        }
      }
    },
  );
}
