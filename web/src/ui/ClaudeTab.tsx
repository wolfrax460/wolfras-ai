/** Settings for letting Claude on claude.ai work on this computer through the owner's connector. */
import { FolderPlus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { connectorView, saveConnector, type ConnectorView, type Permission } from '../lib/api';
import { Row, Toggle } from './common';
import type { SettingsProps } from './Settings';

function Choice({ label, value, onChange }: { label: string; value: Permission; onChange: (v: Permission) => void }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as Permission)}>
      <option value="off">Off</option>
      <option value="ask">Ask me on this computer</option>
      <option value="allow">Allow without asking</option>
    </select>
  );
}

export function ClaudeTab({ settings: s, admin }: SettingsProps) {
  const [form, setForm] = useState<ConnectorView['settings'] | null>(null);
  const [status, setStatus] = useState('');
  const [canAsk, setCanAsk] = useState(true);
  const [folder, setFolder] = useState('');
  const [problem, setProblem] = useState('');

  useEffect(() => {
    if (!admin) return;
    let live = true;
    const read = () =>
      void connectorView(s.apiKey).then(
        (v) => {
          if (!live) return;
          setStatus(v.status);
          setCanAsk(v.canAsk);
          setForm((f) => f ?? v.settings);
        },
        (e: Error) => live && setProblem(e.message),
      );
    read();
    const timer = setInterval(read, 2000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [s.apiKey, admin]);

  if (!admin) return <p className="help">Only the owner can set this up.</p>;
  if (!form) return <p className="help">{problem || 'Loading…'}</p>;
  const change = (next: Partial<ConnectorView['settings']>) => setForm({ ...form, ...next });
  const add = (path: string) => {
    if (path.trim()) change({ folders: [...new Set([...form.folders, path.trim()])] });
    setFolder('');
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void saveConnector(s.apiKey, form).then(
          (v) => (setForm(v.settings), setStatus(v.status), setProblem('')),
          (err: Error) => setProblem(err.message),
        );
      }}
    >
      <p className="help">Claude on claude.ai can work on this computer through a connector you host yourself (the <code>connector</code> folder of the project; its README has the steps).</p>
      <p><strong>Status:</strong> <span role="status">{status}</span></p>
      <Row title="Let Claude connect" help="Takes effect when you press Save.">
        <Toggle label="Let Claude connect" checked={form.enabled} onChange={(enabled) => change({ enabled })} />
      </Row>
      <label className="field">Server address
        <input value={form.url} onChange={(e) => change({ url: e.target.value })} placeholder="https://connector.example.com" />
      </label>
      <label className="field">Computer token (AGENT_TOKEN on the server)
        <input type="password" autoComplete="off" value={form.token} onChange={(e) => change({ token: e.target.value })} placeholder={form.hasToken ? 'Saved. Leave empty to keep it.' : ''} />
      </label>
      <div className="field">Folders Claude may use
        {form.folders.map((f) => (
          <div key={f} className="shared-folder">
            <code>{f}</code>
            <button type="button" aria-label={`Stop sharing ${f}`} onClick={() => change({ folders: form.folders.filter((x) => x !== f) })}><X size={13} /></button>
          </div>
        ))}
        <div className="shared-folder">
          <input aria-label="Folder to share" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="D:\projects\my-app" />
          <button type="button" className="button small" onClick={() => add(folder)}><FolderPlus size={13} /> Add</button>
          {window.wolfrasDesktop && <button type="button" className="button small" onClick={() => void window.wolfrasDesktop!.pickFolder().then((p) => p && add(p))}>Browse…</button>}
        </div>
      </div>
      <Row title="Changing files" help="Reading the shared folders needs no question.">
        <Choice label="Changing files" value={form.writes} onChange={(writes) => change({ writes })} />
      </Row>
      <Row title="Running commands" help="A command is not limited to the folders: it can reach anything you can.">
        <Choice label="Running commands" value={form.commands} onChange={(commands) => change({ commands })} />
      </Row>
      {!canAsk && <p className="help">This is not the desktop app, so it cannot ask you. "Ask me" refuses here.</p>}
      {problem && <pre className="run-error">{problem}</pre>}
      <button className="button primary" type="submit">Save</button>
    </form>
  );
}
