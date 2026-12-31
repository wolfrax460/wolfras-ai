/** Settings for controlling this app from a phone, through the owner's connector. */
import { useEffect, useState } from 'react';
import { connectorView, saveConnector, signOutPhones, type ConnectorView } from '../lib/api';
import { Row, Toggle } from './common';
import type { SettingsProps } from './Settings';

export function RemoteTab({ settings: s, admin }: SettingsProps) {
  const [view, setView] = useState<ConnectorView | null>(null);
  const [form, setForm] = useState<{ remote: boolean; url: string; token: string } | null>(null);
  const [problem, setProblem] = useState('');
  const [done, setDone] = useState('');

  useEffect(() => {
    if (!admin) return;
    let live = true;
    const read = () =>
      void connectorView(s.apiKey).then(
        (v) => {
          if (!live) return;
          setView(v);
          setForm((f) => f ?? { remote: v.settings.remote, url: v.settings.url, token: '' });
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
  if (!form || !view) return <p className="help">{problem || 'Loading…'}</p>;
  const desktop = !!window.wolfrasDesktop;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setDone('');
        void saveConnector(s.apiKey, form).then(
          (v) => (setView(v), setForm({ remote: v.settings.remote, url: v.settings.url, token: '' }), setProblem(''), setDone('Saved.')),
          (err: Error) => setProblem(err.message),
        );
      }}
    >
      <p className="help">Use your phone to chat with the AI on this computer, watch its tasks, answer its questions and read files. It goes through the connector on your own server.</p>
      <p><strong>Status:</strong> <span role="status">{view.status}</span></p>
      <Row title="Phone remote control" help="Whoever has the connector password can then control this app. Takes effect when you press Save.">
        <Toggle label="Phone remote control" checked={form.remote} onChange={(remote) => setForm({ ...form, remote })} />
      </Row>
      <label className="field">Server address
        <input value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://connector.example.com" />
      </label>
      <label className="field">Computer token (AGENT_TOKEN on the server)
        <input type="password" autoComplete="off" value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} placeholder={view.settings.hasToken ? 'Saved. Leave empty to keep it.' : ''} />
      </label>
      {view.settings.url && <p>On your phone open <code>{view.settings.url}/app</code> and choose "Add to Home screen".</p>}
      <p className="help">Keep this window open and set the computer not to sleep. While remote control is on, the app asks the computer to stay awake.</p>
      {!desktop && <p className="help">The phone can only control the desktop app, not this browser page.</p>}
      {problem && <pre className="run-error">{problem}</pre>}
      <div className="remote-buttons">
        <button className="button primary" type="submit">Save</button>
        {view.settings.remote && (
          <button className="button" type="button" onClick={() => void signOutPhones(s.apiKey).then(() => setDone('All phones are signed out.'), (e: Error) => setProblem(e.message))}>Sign out all phones</button>
        )}
        <span className="help" role="status">{done}</span>
      </div>
    </form>
  );
}
