import { useEffect, useState } from 'react';
import * as api from '../lib/api';
import type { SettingsProps } from './Settings';

const PRESETS: [string, string][] = [
  ['openai', 'https://api.openai.com/v1'],
  ['anthropic', 'https://api.anthropic.com/v1'],
  ['gemini', 'https://generativelanguage.googleapis.com/v1beta/openai'],
  ['openrouter', 'https://openrouter.ai/api/v1'],
  ['groq', 'https://api.groq.com/openai/v1'],
  ['deepseek', 'https://api.deepseek.com/v1'],
  ['ollama', 'http://127.0.0.1:11434/v1'],
  ['lmstudio', 'http://127.0.0.1:1234/v1'],
];

const EMPTY = { name: '', baseUrl: '', apiKey: '', models: '' };

export function Providers({ settings: s, onModelsChanged }: SettingsProps) {
  const [providers, setProviders] = useState<api.Provider[]>([]);
  const [form, setForm] = useState(EMPTY);
  const [note, setNote] = useState('');

  useEffect(() => {
    api.listProviders(s.apiKey).then((r) => setProviders(r.providers), (e: Error) => setNote(e.message));
  }, [s.apiKey]);

  const change = async (action: () => Promise<{ providers: api.Provider[] }>, done: () => void) => {
    setNote('Working...');
    try {
      setProviders((await action()).providers);
      setNote('');
      done();
      onModelsChanged();
    } catch (e) {
      setNote((e as Error).message);
    }
  };

  return (
    <>
      <h3>External APIs</h3>
      <p className="help">
        Any OpenAI-compatible API, including Ollama or LM Studio on this computer (no key needed). Keys are saved on this computer or flash disk, in <code>data/providers.json</code>, as plain text.
        Chats sent to these models leave your computer, and the provider may charge you.
      </p>
      {providers.map((p) => (
        <div key={p.name} className="model">
          <span>{p.name}<small>{p.baseUrl} · {p.models.length} models</small></span>
          <button className="button danger" onClick={() => confirm(`Remove ${p.name}?`) && void change(() => api.removeProvider(s.apiKey, p.name), () => {})}>Remove</button>
        </div>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const models = form.models.split(',').map((m) => m.trim()).filter(Boolean);
          void change(() => api.addProvider(s.apiKey, { ...form, models }), () => setForm(EMPTY));
        }}
      >
        <label className="field">
          <span className="row-title">Preset</span>
          <select
            value={PRESETS.find(([, url]) => url === form.baseUrl)?.[0] ?? ''}
            onChange={(e) => {
              const preset = PRESETS.find(([name]) => name === e.target.value);
              setForm({ ...form, name: preset?.[0] ?? '', baseUrl: preset?.[1] ?? '' });
            }}
          >
            <option value="">Custom</option>
            {PRESETS.map(([name]) => <option key={name}>{name}</option>)}
          </select>
        </label>
        <label className="field"><span className="row-title">Provider name</span>
          <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </label>
        <label className="field"><span className="row-title">Base URL</span>
          <input type="url" required value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} />
        </label>
        <label className="field"><span className="row-title">Provider API key</span>
          <input type="password" required={!/^http:\/\/(127\.0\.0\.1|localhost)/.test(form.baseUrl)} autoComplete="off" value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} />
        </label>
        <label className="field"><span className="row-title">Models (optional)</span>
          <input value={form.models} placeholder="Comma separated. Leave empty to ask the provider." onChange={(e) => setForm({ ...form, models: e.target.value })} />
        </label>
        <button className="button primary" type="submit">Add provider</button>
      </form>
      {note && <p className="note" role="alert">{note}</p>}
    </>
  );
}
