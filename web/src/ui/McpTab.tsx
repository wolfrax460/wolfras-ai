import { ClipboardPaste, Plus } from 'lucide-react';
import { useState } from 'react';
import { mcpTools } from '../lib/api';
import { uid } from '../lib/db';
import type { McpServer } from '../lib/types';
import { Row, Toggle } from './common';
import type { SettingsProps } from './Settings';

const empty = (): McpServer => ({ id: uid(), name: '', url: '', token: '', enabled: true });

/** Claude-Desktop-style config, pasted in: either one server's own object, or a whole `{"mcpServers": {...}}` file. */
function parsePaste(text: string): Partial<McpServer> | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  let name = '';
  let entry = value as Record<string, unknown>;
  if (typeof entry.mcpServers === 'object' && entry.mcpServers !== null) {
    const [first, config] = Object.entries(entry.mcpServers as Record<string, unknown>)[0] ?? [];
    if (!config || typeof config !== 'object') return null;
    name = first ?? '';
    entry = config as Record<string, unknown>;
  }
  const out: Partial<McpServer> = { name };
  if (typeof entry.command === 'string') {
    out.command = entry.command;
    out.args = Array.isArray(entry.args) ? entry.args.filter((a): a is string => typeof a === 'string') : [];
  } else if (typeof entry.url === 'string') {
    out.url = entry.url;
  } else return null;
  return out;
}

export function McpTab({ settings: s, update, caps, admin }: SettingsProps) {
  const [form, setForm] = useState<McpServer | null>(null);
  const [status, setStatus] = useState<Record<string, string>>({});
  const [paste, setPaste] = useState('');
  const [pasteProblem, setPasteProblem] = useState('');
  const local = !!form?.command;

  const test = async (server: McpServer) => {
    setStatus((x) => ({ ...x, [server.id]: 'Connecting...' }));
    let text: string;
    try {
      const { tools } = await mcpTools(s.apiKey, server);
      text = `Connected. Tools: ${tools.map((t) => t.name).join(', ') || 'none'}`;
    } catch (e) {
      text = (e as Error).message;
    }
    setStatus((x) => ({ ...x, [server.id]: text }));
  };

  const save = () => {
    if (!form) return;
    const server: McpServer = local
      ? { ...form, url: '', token: '', name: form.name.trim() || form.command!.trim() }
      : { ...form, command: undefined, args: undefined, url: form.url.trim(), name: form.name.trim() || form.url.trim() };
    const exists = s.mcpServers.some((m) => m.id === server.id);
    update({ mcpServers: exists ? s.mcpServers.map((m) => (m.id === server.id ? server : m)) : [...s.mcpServers, server] });
    setForm(null);
    void test(server);
  };

  const applyPaste = () => {
    const found = parsePaste(paste);
    if (!found) {
      setPasteProblem("Couldn't find a server in that. Paste its command/args or url, as JSON.");
      return;
    }
    setForm({ ...empty(), ...found });
    setPaste('');
    setPasteProblem('');
  };

  return (
    <>
      {form ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          {admin && (
            <>
              <textarea
                className="mcp-paste" rows={2} placeholder={'Or paste a server\'s JSON config here, e.g. {"command": "python", "args": ["path/to/server.py"]}'}
                value={paste} onChange={(e) => setPaste(e.target.value)}
              />
              <button className="button small" type="button" disabled={!paste.trim()} onClick={applyPaste}><ClipboardPaste size={13} /> Fill in from that</button>
              {pasteProblem && <p className="note">{pasteProblem}</p>}
              <div className="segmented" role="radiogroup" aria-label="Where this server runs">
                <button type="button" role="radio" aria-checked={!local} onClick={() => setForm({ ...form, command: undefined, args: undefined })}>Remote (URL)</button>
                <button type="button" role="radio" aria-checked={local} onClick={() => setForm({ ...form, command: form.command ?? '', args: form.args ?? [] })}>Local command</button>
              </div>
            </>
          )}
          {local ? (
            <>
              <label className="field"><span className="row-title">Command</span>
                <input required autoFocus placeholder="python" value={form.command ?? ''} onChange={(e) => setForm({ ...form, command: e.target.value })} />
              </label>
              <label className="field"><span className="row-title">Arguments, one per line</span>
                <textarea
                  rows={3} placeholder={'D:\\telegram-messaging\\mcp_server.py'}
                  value={(form.args ?? []).join('\n')}
                  onChange={(e) => setForm({ ...form, args: e.target.value.split('\n').map((a) => a.trim()).filter(Boolean) })}
                />
              </label>
              <p className="help">Runs on this computer, with whatever this app can already reach. Only you can set this up (it needs the admin key).</p>
            </>
          ) : (
            <>
              <label className="field"><span className="row-title">URL</span>
                <input type="url" required autoFocus={!admin} placeholder="https://example.com/mcp" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
              </label>
              <label className="field"><span className="row-title">Bearer token (optional)</span>
                <input type="password" autoComplete="off" value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} />
              </label>
              <p className="help">Public Streamable HTTP servers only. Addresses on localhost or a private network are refused.</p>
            </>
          )}
          <label className="field"><span className="row-title">Name (optional)</span>
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <button className="button primary" type="submit">Save</button>{' '}
          <button className="button" type="button" onClick={() => setForm(null)}>Cancel</button>
        </form>
      ) : (
        <div className="mcp-empty">
          {!s.mcpServers.length && (
            <>
              <strong>Add your first MCP server</strong>
              <p className="help">Connect one by its URL{admin ? ', or run one as a local command' : ''}.</p>
            </>
          )}
          <button className="button primary" onClick={() => setForm(empty())}><Plus size={15} /> Add MCP server</button>
        </div>
      )}
      {s.mcpServers.map((m) => (
        <div key={m.id} className="model">
          <span>{m.name}<small>{m.command ? `${m.command} ${(m.args ?? []).join(' ')}`.trim() : m.url}</small>{status[m.id] && <small>{status[m.id]}</small>}</span>
          <span>
            <Toggle label={`Enable ${m.name}`} checked={m.enabled} onChange={(v) => update({ mcpServers: s.mcpServers.map((x) => (x.id === m.id ? { ...x, enabled: v } : x)) })} />
            <button className="button" onClick={() => void test(m)}>Test</button>
            <button className="button" onClick={() => setForm(m)}>Edit</button>
            <button className="button danger" onClick={() => confirm(`Remove ${m.name}?`) && update({ mcpServers: s.mcpServers.filter((x) => x.id !== m.id) })}>Remove</button>
          </span>
        </div>
      ))}
      <hr />
      <Row title="Enable MCP and browser tools" help="Let the model call tools in chats: your MCP servers, and the tools that run in the browser (current time, JavaScript sandbox, search chats). Tools run without asking first, so only add servers you trust.">
        <Toggle label="Enable MCP and browser tools" checked={s.toolsEnabled} onChange={(v) => update({ toolsEnabled: v })} />
      </Row>
      {admin && (
        <Row title="Agent tools" help="Web search, reading pages, a separate browser, files in the workspace folder and sandboxed code. Clicking, typing and sending data ask you first. Needs the switch above.">
          <Toggle label="Agent tools" checked={s.agentTools} onChange={(v) => update({ agentTools: v })} />
        </Row>
      )}
      {caps && !caps.tools && <p className="note">The current model does not support tool calls, so no tools are offered to it.</p>}
    </>
  );
}
