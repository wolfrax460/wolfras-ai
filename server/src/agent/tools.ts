/** The agent's tools: what the model is told, what needs the user's approval, and what runs. */
import { AgentBrowser } from './browser.js';
import { runCode } from './code.js';
import { request, search, type SearchKeys } from './web.js';
import { ToolError, Workspace } from './workspace.js';
import type { Config } from '../config.js';

type Args = Record<string, unknown>;

interface Tool {
  description: string;
  properties: Record<string, { type: string; description?: string }>;
  required: string[];
  /** Acts on the outside world, so the user must say yes each time. */
  confirm?: (args: Args) => boolean;
  run: (args: Args) => Promise<string> | string;
}

const str = (args: Args, name: string) => {
  if (typeof args[name] !== 'string') throw new ToolError(`"${name}" must be text`);
  return args[name] as string;
};
const text = { type: 'string' };
const ref = { type: 'integer', description: 'Element number from the page listing' };
const always = () => true;

export function createAgent(config: Config) {
  const files = new Workspace(config.workspaceDir);
  const browser = new AgentBrowser({ dataDir: config.dataDir, headless: config.browserHeadless, executable: config.browserPath });
  const searchKeys: SearchKeys = { tavily: config.tavilyKey, brave: config.braveKey };

  const tools: Record<string, Tool> = {
    web_search: {
      description: 'Search the internet. Returns titles, links and snippets.',
      properties: { query: text }, required: ['query'],
      run: (a) => search(str(a, 'query'), searchKeys),
    },
    fetch_page: {
      description: 'Read a public web page or API as text.',
      properties: { url: text }, required: ['url'],
      run: (a) => request('GET', str(a, 'url')),
    },
    http_request: {
      description: 'Send an HTTP request (GET, POST, PUT, PATCH, DELETE) to a public address.',
      properties: { method: text, url: text, headers: { type: 'object' }, body: text }, required: ['method', 'url'],
      confirm: (a) => String(a.method).toUpperCase() !== 'GET' || !!a.headers,
      run: (a) => {
        const method = str(a, 'method').toUpperCase();
        if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) throw new ToolError('Unsupported method');
        const headers = Object.fromEntries(Object.entries((a.headers ?? {}) as Args).map(([k, v]) => [k, String(v)]));
        return request(method, str(a, 'url'), headers, typeof a.body === 'string' ? a.body : undefined);
      },
    },
    browser_open: {
      description: 'Open a page in the agent browser and get its text and numbered elements.',
      properties: { url: text }, required: ['url'],
      run: (a) => browser.open(str(a, 'url')),
    },
    browser_read: { description: 'Read the current browser page again.', properties: {}, required: [], run: () => browser.read() },
    browser_click: {
      description: 'Click an element in the agent browser.',
      properties: { ref }, required: ['ref'], confirm: always,
      run: (a) => browser.click(Number(a.ref)),
    },
    browser_type: {
      description: 'Type into a field in the agent browser, optionally pressing Enter.',
      properties: { ref, text, submit: { type: 'boolean' } }, required: ['ref', 'text'], confirm: always,
      run: (a) => browser.type(Number(a.ref), str(a, 'text'), a.submit === true),
    },
    list_files: { description: 'List the files in your workspace folder.', properties: {}, required: [], run: () => files.search() },
    search_files: {
      description: 'Find a phrase in workspace file names and contents.',
      properties: { query: text }, required: ['query'],
      run: (a) => files.search(str(a, 'query')),
    },
    read_file: { description: 'Read a workspace file.', properties: { path: text }, required: ['path'], run: (a) => files.read(str(a, 'path')).slice(0, 8000) },
    write_file: {
      description: 'Create or replace a workspace file.',
      properties: { path: text, content: text }, required: ['path', 'content'],
      run: (a) => files.write(str(a, 'path'), str(a, 'content')),
    },
    edit_file: {
      description: 'Replace one exact piece of text in a workspace file.',
      properties: { path: text, old_text: text, new_text: text }, required: ['path', 'old_text', 'new_text'],
      run: (a) => files.edit(str(a, 'path'), str(a, 'old_text'), str(a, 'new_text')),
    },
    run_code: {
      description: 'Run JavaScript in a sandbox. No network. Can use console.log, readFile(path), writeFile(path, text), listFiles().',
      properties: { code: text }, required: ['code'],
      run: (a) => runCode(str(a, 'code'), files),
    },
  };

  return {
    definitions: () =>
      Object.entries(tools).map(([name, t]) => ({
        type: 'function' as const,
        function: { name, description: t.description, parameters: { type: 'object', properties: t.properties, required: t.required } },
      })),
    needsApproval: (name: string, args: Args) => !!tools[name]?.confirm?.(args),
    async call(name: string, args: Args, approved: boolean): Promise<string> {
      const tool = Object.hasOwn(tools, name) ? tools[name] : undefined;
      if (!tool) throw new ToolError('Unknown tool');
      if (tool.confirm?.(args) && !approved) throw new ToolError('The user has not approved this action');
      return tool.run(args);
    },
    close: () => browser.close(),
  };
}
