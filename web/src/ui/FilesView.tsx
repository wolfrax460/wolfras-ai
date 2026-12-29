/** The working folder as a tree with a filter, and a highlighted viewer. */
import { ChevronDown, ChevronRight, Code2, Copy, FileText, FolderOpen, RefreshCw, SquareTerminal } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { fileContent, listFiles, type Entry } from '../lib/api';
import { copyText } from './common';
import { Markdown } from './Markdown';

/** A fence longer than any run of backticks in the file, so the file cannot end it early. */
export function fenced(name: string, text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${name.includes('.') ? name.split('.').at(-1) : ''}\n${text}\n${fence}`;
}

export function FilesView({ apiKey, folder, shown }: { apiKey: string; folder: string | undefined; shown: string }) {
  const [tree, setTree] = useState<Record<string, Entry[]>>({});
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [matches, setMatches] = useState<string[]>([]);
  const [file, setFile] = useState<{ path: string; text: string } | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(
    (path: string) =>
      void listFiles(apiKey, folder, path).then(
        (r) => (setTree((t) => ({ ...t, [path]: r.entries })), setError('')),
        (e: Error) => setError(e.message),
      ),
    [apiKey, folder],
  );
  useEffect(() => {
    setTree({});
    setOpen(new Set());
    setFile(null);
    load('');
  }, [load]);

  useEffect(() => {
    if (!filter.trim()) return setMatches([]);
    const timer = setTimeout(() => void listFiles(apiKey, folder, '', filter.trim()).then((r) => setMatches(r.matches), () => {}), 200);
    return () => clearTimeout(timer);
  }, [apiKey, folder, filter]);

  const view = (path: string) =>
    void fileContent(apiKey, folder, path).then(
      (r) => (setFile({ path, text: r.text }), setError('')),
      (e: Error) => setError(e.message),
    );

  const toggle = (path: string) => {
    const next = new Set(open);
    if (next.has(path)) next.delete(path);
    else {
      next.add(path);
      load(path);
    }
    setOpen(next);
  };

  const rows = (dir: string, depth: number): React.ReactNode =>
    tree[dir]?.map((e) => {
      const path = dir ? `${dir}/${e.name}` : e.name;
      return (
        <li key={path}>
          <button style={{ paddingLeft: 6 + depth * 14 }} onClick={() => (e.dir ? toggle(path) : view(path))}>
            {e.dir ? (open.has(path) ? <ChevronDown size={14} /> : <ChevronRight size={14} />) : <FileText size={13} />} {e.name}
          </button>
          {e.dir && open.has(path) && <ul>{rows(path, depth + 1)}</ul>}
        </li>
      );
    });

  const desktop = window.wolfrasDesktop;
  return (
    <div className="files-view">
      <div className="open-in">
        {desktop && (
          <>
            <button className="button small" onClick={() => void desktop.openIn('explorer', shown)}><FolderOpen size={13} /> Explorer</button>
            <button className="button small" onClick={() => void desktop.openIn('vscode', shown)}><Code2 size={13} /> VS Code</button>
            <button className="button small" onClick={() => void desktop.openIn('powershell', shown)}><SquareTerminal size={13} /> PowerShell</button>
          </>
        )}
        {shown && <button className="button small" onClick={() => void copyText(shown)}><Copy size={13} /> Copy path</button>}
        <button className="button small" aria-label="Refresh files" onClick={() => [...new Set(['', ...open])].forEach(load)}><RefreshCw size={13} /></button>
      </div>
      {error && <pre className="run-error">{error}</pre>}
      {file ? (
        <>
          <div className="file-head"><strong>{file.path}</strong><button className="button small" onClick={() => setFile(null)}>Back to files</button></div>
          <Markdown text={fenced(file.path, file.text)} />
        </>
      ) : (
        <>
          <input aria-label="Filter files" placeholder="Filter files" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <ul className="tree">
            {filter.trim()
              ? matches.map((m) => <li key={m}><button onClick={() => view(m)}><FileText size={13} /> {m}</button></li>)
              : rows('', 0)}
            {!filter.trim() && tree['']?.length === 0 && <li className="help">The folder is empty.</li>}
          </ul>
        </>
      )}
    </div>
  );
}
