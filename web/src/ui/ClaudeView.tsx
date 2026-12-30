/** What Claude (through the connector) is doing on this computer, as it happens. */
import { useState } from 'react';
import type { ConnectorView } from '../lib/api';
import { diff } from '../lib/diff';

const WHAT: Record<string, string> = {
  list_folders: 'Looked at the shared folders', list_files: 'Listed', search_files: 'Searched for', read_file: 'Read',
  write_file: 'Write', edit_file: 'Edit', run_command: 'Command',
};

export function ClaudeView({ view, onSettings }: { view: ConnectorView | null; onSettings: () => void }) {
  const [open, setOpen] = useState<Record<number, boolean>>({});
  if (!view) return <p className="help">Loading…</p>;
  return (
    <div className="claude-view">
      <div className="claude-status">
        <span role="status">{view.settings.enabled ? view.status : 'Claude is not connected to this computer.'}</span>
        <button className="button small" onClick={onSettings}>Set up</button>
      </div>
      {!view.activity.length && <p className="help">Everything Claude reads, changes or runs from claude.ai shows up here.</p>}
      {[...view.activity].reverse().map((a, i) => {
        // The newest entry and anything that changed a file or ran a command start open.
        const shown = open[a.id] ?? (i === 0 || a.tool === 'run_command' || !!a.change);
        return (
          <div key={a.id} className={`run claude-${a.state.split(' ')[0]}`}>
            <button className="run-head" aria-expanded={shown} onClick={() => setOpen({ ...open, [a.id]: !shown })}>
              <strong>{WHAT[a.tool] ?? a.tool}</strong> {a.detail}
              <span className="when">{a.state === 'done' ? new Date(a.time).toLocaleTimeString() : a.state}</span>
            </button>
            {shown && a.folder && <div className="help">{a.folder}</div>}
            {shown && (a.change ? (
              <div className="diff">
                {diff(a.change.before, a.change.after).map((l, n) => (
                  <div key={n} className={l.kind === '+' ? 'added' : l.kind === '-' ? 'removed' : ''}>{l.kind === '…' ? '⋯' : `${l.kind} ${l.text}`}</div>
                ))}
              </div>
            ) : (
              <pre>{a.result || (a.state === 'waiting for you' ? 'Answer the box on your screen.' : 'working…')}</pre>
            ))}
          </div>
        );
      })}
    </div>
  );
}
