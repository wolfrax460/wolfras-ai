import type { ModelEntry, ServerInfo, Timings, ToolCall } from './types';

export const mediaBlob = async (key: string, path: string, folder?: string) =>
  (await send('/api/files/media?' + new URLSearchParams({ path, ...(folder !== undefined ? { folder } : {}) }), key)).blob();

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function send(path: string, apiKey: string, init: RequestInit & { json?: unknown } = {}): Promise<Response> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
  if (apiKey) headers.authorization = `Bearer ${apiKey.trim()}`;
  if (init.json !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new ApiError('Server is not running or unreachable', 0);
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new ApiError(data?.error?.message ?? `Request failed (${res.status})`, res.status);
  }
  return res;
}

const json = async <T>(path: string, key: string, init?: RequestInit & { json?: unknown }) =>
  (await (await send(path, key, init)).json()) as T;

export async function health(): Promise<boolean> {
  try {
    return (await json<{ upstream: boolean }>('/api/health', '')).upstream;
  } catch {
    return false;
  }
}

export const computerMemory = (key: string) => json<{ used: number; total: number }>('/api/memory', key);
export const serverInfo = (key: string) => json<ServerInfo>('/api/info', key);
export const listModels = (key: string) => json<{ router: boolean; models: ModelEntry[] }>('/api/models', key);
export const modelAction = (key: string, action: 'load' | 'unload' | 'download', model: string) =>
  json(`/api/models/${action}`, key, { method: 'POST', json: { model } });
export const deleteModel = (key: string, model: string) =>
  json(`/api/models?model=${encodeURIComponent(model)}`, key, { method: 'DELETE' });
export const searchHf = (key: string, q: string) =>
  json<{ results: { id: string; downloads: number }[] }>(`/api/hf/search?q=${encodeURIComponent(q)}`, key);

export interface RemoteTool {
  name: string;
  description: string;
  inputSchema: object;
}
type McpHandle = { url: string; token: string; command?: string; args?: string[] };
const mcpBody = (server: McpHandle) => (server.command ? { command: server.command, args: server.args ?? [] } : { url: server.url, token: server.token });
export const mcpTools = (key: string, server: McpHandle) =>
  json<{ tools: RemoteTool[] }>('/api/mcp/tools', key, { method: 'POST', json: mcpBody(server) });
export const mcpCall = (key: string, server: McpHandle, name: string, args: unknown, signal?: AbortSignal) =>
  json<{ text: string; isError: boolean }>('/api/mcp/call', key, {
    method: 'POST',
    json: { ...mcpBody(server), name, arguments: args },
    signal,
  });

export interface Provider {
  name: string;
  baseUrl: string;
  models: string[];
}
type Providers = { providers: Provider[] };
export const listProviders = (key: string) => json<Providers>('/api/providers', key);
export const addProvider = (key: string, provider: object) => json<Providers>('/api/providers', key, { method: 'POST', json: provider });
export const removeProvider = (key: string, name: string) =>
  json<Providers>(`/api/providers?name=${encodeURIComponent(name)}`, key, { method: 'DELETE' });

export interface AgentDefinition {
  type: 'function';
  function: { name: string; description: string; parameters: object };
}
export const agentTools = (key: string) => json<{ tools: AgentDefinition[] }>('/api/agent/tools', key);
export const agentCall = (key: string, name: string, args: unknown, approved: boolean, signal?: AbortSignal, folder?: string) =>
  json<{ text?: string; image?: string; files?: string[]; needsApproval?: boolean; sandboxed?: boolean; edit?: boolean }>('/api/agent/call', key, {
    method: 'POST',
    json: { name, arguments: args, approved, folder },
    signal,
  });

export const agentFolder = (key: string) => json<{ folder: string; chosen: boolean; path?: string }>('/api/agent/folder', key);
export const setAgentFolder = (key: string, folder: string) =>
  json<{ folder: string }>('/api/agent/folder', key, { method: 'POST', json: { folder } });
/** `folder` is the chat's own; left out, the computer's default is used. */
const query = (values: Record<string, string | undefined>) => {
  const given = Object.entries(values).filter((v): v is [string, string] => v[1] !== undefined);
  return given.length ? `?${new URLSearchParams(given)}` : '';
};
export const agentContext = (key: string, folder?: string) => json<{ text: string }>(`/api/agent/context${query({ folder })}`, key);
export interface Entry {
  name: string;
  dir: boolean;
}
export const listFiles = (key: string, folder: string | undefined, path: string, filter?: string) =>
  json<{ entries: Entry[]; matches: string[] }>(`/api/files${query({ folder, path, filter })}`, key);
export const fileContent = (key: string, folder: string | undefined, path: string) =>
  json<{ text: string }>(`/api/files/content${query({ folder, path })}`, key);
export const saveFile = (key: string, body: { folder?: string; path: string; text: string; was: string }) =>
  json<{ saved: boolean }>('/api/files/content', key, { method: 'PUT', json: body });
export interface BrowserView {
  open: boolean;
  choice: 'auto' | 'edge' | 'chrome' | 'mine';
  running?: 'edge' | 'chrome' | null;
  url?: string;
  title?: string;
  width?: number;
  height?: number;
  image?: string | null;
  paused?: boolean;
  /** The AI used the browser in the last few seconds. */
  active?: boolean;
  history?: { url: string; title: string }[];
  /** Set when "My browser" is chosen. */
  mine?: { connected: boolean; tab: { title: string; url: string } | null; paired: boolean; port: number; code: string | null; folder: string };
}
export const browserView = (key: string) => json<BrowserView>('/api/browser', key);
export const browserInput = (key: string, action: object) => json<BrowserView>('/api/browser', key, { method: 'POST', json: action });
export const browserExport = (key: string) => send('/api/browser/export', key).then((res) => res.blob());

/** Voice typing: a WAV recording in, the words it heard out. */
export const transcribeAudio = (key: string, wav: Uint8Array) =>
  json<{ text: string }>('/api/voice/transcribe', key, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav as BodyInit }).then((r) => r.text);
export type Permission = 'off' | 'ask' | 'allow';
export interface ConnectorView {
  settings: { enabled: boolean; url: string; token: string; hasToken: boolean; folders: string[]; writes: Permission; commands: Permission; remote: boolean };
  status: string;
  canAsk: boolean;
  activity: {
    id: number; time: number; tool: string; folder: string; detail: string;
    state: 'waiting for you' | 'working' | 'done' | 'failed'; result: string;
    change?: { before: string; after: string };
  }[];
  messages: { id: number; time: number; from: 'you' | 'claude'; text: string; read: boolean; image?: { mimeType: string; data: string } }[];
  listening: boolean;
}
export const messageClaude = (key: string, text: string, image?: { mimeType: string; data: string }) =>
  json<ConnectorView>('/api/connector/message', key, { method: 'POST', json: { text, image } });
export const connectorView = (key: string) => json<ConnectorView>('/api/connector', key);
export const saveConnector = (key: string, body: Partial<ConnectorView['settings']>) =>
  json<ConnectorView>('/api/connector', key, { method: 'PUT', json: body });
export const createChatFolder = (key: string, id: string, title: string) =>
  json<{ folder: string }>('/api/agent/chat-folder', key, { method: 'POST', json: { id, title } });
export const saveTranscript = (key: string, body: { folder?: string; id: string; title: string; markdown: string }) =>
  json<{ file: string }>('/api/agent/transcript', key, { method: 'POST', json: body });
export const terminalShells = (key: string) => json<{ shells: string[] }>('/api/terminal', key);
export async function runTerminal(
  key: string,
  body: { target: string; command: string; cwd: string; root: boolean; folder?: string },
  signal: AbortSignal,
  onText: (text: string) => void,
): Promise<{ code: number | null; cwd: string }> {
  const res = await send('/api/terminal', key, { method: 'POST', json: body, signal });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let tail: string | null = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (tail !== null) tail += value;
    else {
      // What follows the last record separator says how it ended.
      const at = value.indexOf('\x1e');
      if (at < 0) onText(value);
      else {
        onText(value.slice(0, at));
        tail = value.slice(at + 1);
      }
    }
  }
  return tail ? (JSON.parse(tail) as { code: number | null; cwd: string }) : { code: -1, cwd: body.cwd };
}

export interface Answer {
  content?: string;
  tool_calls?: ToolCall[];
}
export async function completeMessage(key: string, body: object, signal?: AbortSignal): Promise<Answer> {
  const data = await json<{ choices?: { message?: Answer }[] }>('/v1/chat/completions', key, {
    method: 'POST',
    json: { ...body, stream: false },
    signal,
  });
  return data.choices?.[0]?.message ?? {};
}

export async function complete(key: string, body: object, signal?: AbortSignal): Promise<string> {
  const data = await json<{ choices?: { message?: { content?: string } }[] }>('/v1/chat/completions', key, {
    method: 'POST',
    json: { ...body, stream: false },
    signal,
  });
  return data.choices?.[0]?.message?.content ?? '';
}

export interface Draft {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  timings?: Timings;
  finish: string | null;
}

interface Chunk {
  error?: { message: string };
  timings?: Timings;
  choices?: {
    finish_reason?: string | null;
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      /** What some outside APIs call it. */
      reasoning?: string | null;
      tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[];
    };
  }[];
}

export function applyChunk(draft: Draft, chunk: Chunk): void {
  if (chunk.error) throw new ApiError(chunk.error.message, 502);
  if (chunk.timings) draft.timings = chunk.timings;
  const choice = chunk.choices?.[0];
  if (!choice) return;
  draft.content += choice.delta?.content ?? '';
  draft.reasoning += choice.delta?.reasoning_content ?? choice.delta?.reasoning ?? '';
  for (const t of choice.delta?.tool_calls ?? []) {
    const call = (draft.toolCalls[t.index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
    if (t.id) call.id = t.id;
    call.function.name += t.function?.name ?? '';
    call.function.arguments += t.function?.arguments ?? '';
  }
  if (choice.finish_reason) draft.finish = choice.finish_reason;
}

export async function streamChat(key: string, body: object, signal: AbortSignal, draft: Draft, onUpdate: () => void): Promise<void> {
  const res = await send('/v1/chat/completions', key, {
    method: 'POST',
    json: { ...body, stream: true, timings_per_token: true },
    signal,
  });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') return;
      applyChunk(draft, JSON.parse(payload) as Chunk);
      onUpdate();
    }
  }
  // Ending without [DONE] means the connection was cut.
  if (!draft.finish) throw new ApiError('The connection to the server was lost', 0);
}

export interface SystemStats {
  cpu: number;
  ramUsed: number;
  ramTotal: number;
  diskFree: number | null;
}
export interface FileChange {
  path: string;
  before: string | null;
  after: string;
}
export const systemStats = (key: string) => json<SystemStats>('/api/system', key);
export const agentChanges = (key: string, folder?: string) => json<{ changes: FileChange[] }>(`/api/agent/changes${query({ folder })}`, key);
export const agentUndo = (key: string) => json<{ restored: number }>('/api/agent/undo', key, { method: 'POST' });
export const agentStop = (key: string) => json('/api/agent/stop', key, { method: 'POST' });
export const setLocalModel = (key: string, on: boolean) => json('/api/local-model', key, { method: 'POST', json: { on } });
export const providerModels = (key: string, target: { name: string } | { baseUrl: string; apiKey: string }) =>
  json<{ models: string[] }>('/api/providers/models', key, { method: 'POST', json: target });

export interface RemoteCommand {
  type: string;
  chat?: string | null;
  text?: string;
  queue?: boolean;
  id?: string;
  allowed?: boolean;
  path?: string;
  /** A photo the phone attached to a "send". */
  image?: { mimeType: string; data: string };
}
export const remoteState = (key: string, state: object) => json<{ sent: boolean }>('/api/remote/state', key, { method: 'PUT', json: { state } });
export const remoteCommands = (key: string, signal: AbortSignal) => json<{ commands: { id: string; command: RemoteCommand }[] }>('/api/remote/commands', key, { signal });
export const remoteResult = (key: string, id: string, ok: boolean, text: string) =>
  json('/api/remote/result', key, { method: 'POST', json: { id, ok, text } }).then(() => {}, () => {});
export const signOutPhones = (key: string) => json<ConnectorView>('/api/remote/sign-out', key, { method: 'POST' });
