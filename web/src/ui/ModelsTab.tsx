import { AudioLines, Brain, Eye, Wrench } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import * as api from '../lib/api';
import { groupModels, modelName } from '../lib/models';
import type { ModelEntry } from '../lib/types';
import { Row, Toggle } from './common';
import { Providers } from './Providers';
import type { SettingsProps } from './Settings';

const SUGGESTED = [
  'unsloth/Qwen3.5-9B-GGUF:Q4_K_M',
  'unsloth/Qwen3.5-4B-GGUF:Q4_K_M',
  'ggml-org/gemma-3-4b-it-GGUF:Q4_K_M',
];

function Manager({ settings: s, caps, onModelsChanged }: SettingsProps) {
  const key = s.apiKey;
  const [models, setModels] = useState<ModelEntry[]>([]);
  const [router, setRouter] = useState(true);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<string[]>([]);
  const [problem, setProblem] = useState('');

  const refresh = useCallback(async () => {
    try {
      const data = await api.listModels(key);
      setModels(data.models);
      setRouter(data.router);
    } catch (e) {
      setProblem((e as Error).message);
    }
  }, [key]);

  useEffect(() => {
    void refresh();
    // Polling shows load and download progress.
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    setFound([]);
    if (!s.hfSearch || query.trim().length < 2) return;
    let stale = false;
    const timer = setTimeout(() => {
      api.searchHf(key, query).then(
        (r) => !stale && setFound(r.results.map((m) => m.id)),
        (e: Error) => !stale && setProblem(e.message),
      );
    }, 400);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [query, s.hfSearch, key]);

  const run = async (action: () => Promise<unknown>, recheck = true) => {
    setProblem('');
    try {
      await action();
    } catch (e) {
      setProblem((e as Error).message);
    }
    await refresh();
    // Re-checking the server after an unload would load the model straight back.
    if (recheck) onModelsChanged();
  };

  const needle = query.trim().toLowerCase();
  const have = models.filter((m) => m.id.toLowerCase().includes(needle));
  const offers = [...new Set([...SUGGESTED.filter((id) => id.toLowerCase().includes(needle)), ...found])].filter(
    (id) => !models.some((m) => m.id === id || m.id.startsWith(`${id}:`)),
  );
  const active = models.find((m) => m.active);
  const unload = (m: ModelEntry) => m.status === 'loaded' || m.status === 'sleeping';

  return (
    <>
      <h3>Models on this server</h3>
      {!router && (
        <p className="help">llama-server is running a single model. Start it without <code>-m</code> or <code>-hf</code> (router mode) to download and switch models here.</p>
      )}
      <input className="wide" placeholder="Filter or search models" aria-label="Search models" value={query} onChange={(e) => setQuery(e.target.value)} />
      {problem && <p className="note" role="alert">{problem}</p>}
      {groupModels(have, s.groupByFamily).map(([family, list]) => (
        <div key={family}>
          {family && <h4>{family}</h4>}
          {list.map((m) => (
            <div key={m.id} className="model">
              <span>
                {modelName(m.id, s.modelNames)}
                {s.showCapabilities && (
                  <span className="caps">
                    {m.vision && <Eye size={13} aria-label="vision" />}
                    {m.audio && <AudioLines size={13} aria-label="audio" />}
                    {m.id === active?.id && caps?.reasoning && <Brain size={13} aria-label="reasoning" />}
                    {m.id === active?.id && caps?.tools && <Wrench size={13} aria-label="tools" />}
                  </span>
                )}
                <small>
                  {m.active ? 'in use · ' : ''}{m.status}
                  {m.progress !== null ? ` ${Math.round(m.progress * 100)}%` : ''}
                </small>
              </span>
              {router && (
                <span>
                  <button className="button" disabled={m.active && unload(m)} onClick={() => void run(() => api.modelAction(key, 'load', m.id))}>Use</button>
                  {(unload(m) || m.status === 'downloading') && <button className="button" onClick={() => void run(() => api.modelAction(key, 'unload', m.id), false)}>{m.status === 'downloading' ? 'Pause' : 'Unload'}</button>}
                  {m.status === 'incomplete' && <button className="button" onClick={() => void run(() => api.modelAction(key, 'download', m.id))}>Resume</button>}
                  {m.status !== 'loading' && !m.active && (
                    <button className="button danger" onClick={() => confirm(`Delete ${m.id} from the server?`) && void run(() => api.deleteModel(key, m.id))}>Delete</button>
                  )}
                </span>
              )}
            </div>
          ))}
        </div>
      ))}
      {router && offers.length > 0 && (
        <>
          <h4>Available to download</h4>
          {offers.map((id) => (
            <div key={id} className="model">
              <span>{modelName(id, s.modelNames)}<small>{id}</small></span>
              <button className="button" onClick={() => confirm(`Download ${id}? Check that it fits in your server's memory.`) && void run(() => api.modelAction(key, 'download', id))}>Download</button>
            </div>
          ))}
        </>
      )}
    </>
  );
}

export function ModelsTab(props: SettingsProps) {
  const { settings: s, update } = props;
  return (
    <>
      <h3>Hugging Face</h3>
      <Row title="Search Hugging Face models" help="Let the search look for models on Hugging Face too, besides the suggested ones.">
        <Toggle label="Search Hugging Face models" checked={s.hfSearch} onChange={(v) => update({ hfSearch: v })} />
      </Row>
      <h3>Names</h3>
      <label className="field">
        <span className="row-title">Model names</span>
        <select value={s.modelNames} onChange={(e) => update({ modelNames: e.target.value as typeof s.modelNames })}>
          <option value="short">Short</option>
          <option value="detailed">Detailed</option>
          <option value="raw">Raw</option>
        </select>
        <span className="help">Short: the name alone. Detailed: the organization and quantization too. Raw: the full identifier.</span>
      </label>
      <Row title="Group models by family" help='Group models into families (e.g. "Qwen") in the models manager.'>
        <Toggle label="Group models by family" checked={s.groupByFamily} onChange={(v) => update({ groupByFamily: v })} />
      </Row>
      <Row title="Show model modalities & capabilities in models selector" help="Show the vision, audio, reasoning and tools icons on model rows.">
        <Toggle label="Show model capabilities" checked={s.showCapabilities} onChange={(v) => update({ showCapabilities: v })} />
      </Row>
      {props.admin ? <>
        <Row title="Use the offline model" help="On: the model on your disk is loaded into RAM. Off: it uses no memory and only outside APIs answer. It starts off each time you open the app.">
          <Toggle label="Use the offline model" checked={props.localOn} onChange={props.onLocal} />
        </Row>
        <Providers {...props} /><Manager {...props} /></> : <p className="help">Signed-in users see one model, Wolfras AI. Enter the admin key in General to manage models.</p>}
    </>
  );
}
