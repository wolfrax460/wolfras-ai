import { useEffect, useState } from 'react';
import * as api from '../lib/api';
import { ModelPicks } from './ModelPicks';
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
  // The model list fetched for the form, or for a saved provider being edited.
  const [offered, setOffered] = useState<{ provider: string | null; models: string[] } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());

  const fetchList = async (provider: api.Provider | null) => {
    setNote('Fetching models...');
    setOffered(null);
    try {
      const target = provider ? { name: provider.name } : { baseUrl: form.baseUrl, apiKey: form.apiKey };
      const { models } = await api.providerModels(s.apiKey, target);
      const already = provider ? provider.models : form.models.split(',').map((m) => m.trim());
      setPicked(new Set(already.filter((m) => models.includes(m))));
      setOffered({ provider: provider?.name ?? null, models });
      setNote('');
    } catch (e) {
      setNote((e as Error).message);
    }
  };
  const closeList = () => {
    setOffered(null);
    setPicked(new Set());
  };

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
          <span>
            <button className="button" onClick={() => void fetchList(p)}>Choose models</button>
            <button className="button danger" onClick={() => confirm(`Remove ${p.name}?`) && void change(() => api.removeProvider(s.apiKey, p.name), closeList)}>Remove</button>
          </span>
          {offered?.provider === p.name && (
            <div className="wide">
              <ModelPicks models={offered.models} picked={picked} onChange={setPicked} />
              <button
                className="button primary" disabled={!picked.size}
                onClick={() => void change(() => api.addProvider(s.apiKey, { name: p.name, models: [...picked] }), closeList)}
              >
                Save models
              </button>
              <button className="button" onClick={closeList}>Cancel</button>
            </div>
          )}
        </div>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const typed = form.models.split(',').map((m) => m.trim()).filter(Boolean);
          const models = offered?.provider === null && picked.size ? [...picked] : typed;
          void change(() => api.addProvider(s.apiKey, { ...form, models }), () => {
            setForm(EMPTY);
            closeList();
          });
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
        <div className="field">
          <button type="button" className="button" disabled={!form.baseUrl} onClick={() => void fetchList(null)}>Fetch models</button>
          {offered?.provider === null && <ModelPicks models={offered.models} picked={picked} onChange={setPicked} />}
        </div>
        <label className="field"><span className="row-title">Models (optional)</span>
          <input value={form.models} placeholder="Comma separated. Leave empty to ask the provider." onChange={(e) => setForm({ ...form, models: e.target.value })} />
        </label>
        <button className="button primary" type="submit">Add provider</button>
      </form>
      {note && <p className="note" role="alert">{note}</p>}
    </>
  );
}
