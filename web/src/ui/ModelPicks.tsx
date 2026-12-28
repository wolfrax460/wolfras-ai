/** A searchable tick list of the models a provider offers. */
import { useState } from 'react';

export function ModelPicks(props: { models: string[]; picked: Set<string>; onChange: (next: Set<string>) => void }) {
  const [query, setQuery] = useState('');
  const shown = props.models.filter((m) => m.toLowerCase().includes(query.toLowerCase().trim()));
  const set = (ids: string[], on: boolean) => {
    const next = new Set(props.picked);
    for (const id of ids) on ? next.add(id) : next.delete(id);
    props.onChange(next);
  };
  return (
    <div className="picks">
      <input aria-label="Filter models" placeholder={`Search ${props.models.length} models`} value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="picks-tools">
        <span className="help">{props.picked.size} chosen</span>
        <button type="button" className="button small" onClick={() => set(shown, true)}>Choose all shown</button>
        <button type="button" className="button small" onClick={() => set(shown, false)}>Clear shown</button>
      </div>
      <ul>
        {shown.map((m) => (
          <li key={m}>
            <label><input type="checkbox" checked={props.picked.has(m)} onChange={(e) => set([m], e.target.checked)} /> {m}</label>
          </li>
        ))}
        {!shown.length && <li className="help">No model has that name.</li>}
      </ul>
    </div>
  );
}
