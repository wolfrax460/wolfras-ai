/** The working folder as a tree, with open files in tabs that can be read, edited and saved. */
import { ChevronDown, ChevronRight, Code2, Copy, File, FileCode, FileImage, FileJson, FileText, Folder, FolderOpen, MessageSquarePlus, RefreshCw, Save, SquareTerminal, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { fileContent, listFiles, saveFile, type Entry } from '../lib/api';
import { copyText } from './common';
import { Markdown } from './Markdown';

/** A fence longer than any run of backticks in the file, so the file cannot end it early. */
export function fenced(name: string, text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${name.includes('.') ? name.split('.').at(-1) : ''}\n${text}\n${fence}`;
}

function FileIcon({ name }: { name: string }) {
  const kind = name.split('.').at(-1)!.toLowerCase();
  const Icon = /^(js|jsx|ts|tsx|py|html|css|sh|ps1|bat|cmd|php|java|c|cpp|h|cs|go|rs|sql)$/.test(kind) ? FileCode
    : /^(png|jpe?g|gif|svg|webp|ico|bmp)$/.test(kind) ? FileImage
    : /^(json|ya?ml|toml)$/.test(kind) ? FileJson
    : /^(txt|md|log|csv)$/.test(kind) ? FileText : File;
  return <Icon size={14} />;
}

/** "D:\\a\\b" as D:\\ > a > b, ending with the open file. */
function Breadcrumb({ folder, file }: { folder: string; file: string }) {
  const parts = [...folder.split(/[\\/]/), ...file.split('/')].filter(Boolean);
  if (!parts.length) return null;
  if (/^[a-z]:$/i.test(parts[0]!)) parts[0] += '\\';
  return (
    <ol className="breadcrumb" aria-label="Location">
      {parts.map((p, i) => <li key={i}>{i > 0 && <ChevronRight size={12} />}{p}</li>)}
    </ol>
  );
}

export const lineNumbers = (text: string) => Array.from({ length: text.split('\n').length }, (_, i) => i + 1).join('\n');

interface Open {
  path: string;
  /** As on disk when it was read or last saved. */
  saved: string;
  text: string;
  editing: boolean;
}

// Kept per folder outside the component, so unsaved typing survives switching panels.
const kept = new Map<string, { files: Open[]; current: string }>();

export function FilesView({ apiKey, folder, shown, location, changed }: { apiKey: string; folder: string | undefined; shown: string; location: string; changed: string[] }) {
  const [tree, setTree] = useState<Record<string, Entry[]>>({});
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [matches, setMatches] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [, setVersion] = useState(0);
  const id = folder ?? '';
  if (!kept.has(id)) kept.set(id, { files: [], current: '' });
  const state = kept.get(id)!;
  const redraw = () => setVersion((v) => v + 1);
  const file = state.files.find((f) => f.path === state.current);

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
    load('');
  }, [load]);

  useEffect(() => {
    if (!filter.trim()) return setMatches([]);
    const timer = setTimeout(() => void listFiles(apiKey, folder, '', filter.trim()).then((r) => setMatches(r.matches), () => {}), 200);
    return () => clearTimeout(timer);
  }, [apiKey, folder, filter]);

  /** Reads the file again unless there is unsaved typing, so changes by the AI show. */
  const view = (path: string) => {
    state.current = path;
    redraw();
    void fileContent(apiKey, folder, path).then(
      (r) => {
        const old = state.files.find((f) => f.path === path);
        if (!old) state.files.push({ path, saved: r.text, text: r.text, editing: false });
        else if (old.text === old.saved) Object.assign(old, { saved: r.text, text: r.text });
        setError('');
        redraw();
      },
      (e: Error) => setError(e.message),
    );
  };

  const close = (path: string) => {
    const f = state.files.find((x) => x.path === path);
    if (f && f.text !== f.saved && !confirm(`${path} has changes that are not saved. Close it anyway?`)) return;
    state.files = state.files.filter((x) => x.path !== path);
    if (state.current === path) state.current = '';
    redraw();
  };

  const save = (f: Open) => {
    const text = f.text;
    void saveFile(apiKey, { folder, path: f.path, text, was: f.saved }).then(
      () => ((f.saved = text), setError(''), redraw()),
      (e: Error) => setError(e.message),
    );
  };

  const toggle = (path: string) => {
    const next = new Set(open);
    if (next.has(path)) next.delete(path);
    else {
      next.add(path);
      load(path);
    }
    setOpen(next);
  };

  const mark = (path: string) => changed.includes(path) && <span className="ai-changed" title="Changed by the AI" aria-hidden="true">●</span>;

  const rows = (dir: string, depth: number): React.ReactNode =>
    tree[dir]?.map((e) => {
      const path = dir ? `${dir}/${e.name}` : e.name;
      return (
        <li key={path}>
          <button style={{ paddingLeft: 6 + depth * 14 }} onClick={() => (e.dir ? toggle(path) : view(path))}>
            {e.dir ? (
              <>
                {open.has(path) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <Folder size={14} className="folder-icon" />
              </>
            ) : <FileIcon name={e.name} />} {e.name}{mark(path)}
          </button>
          {e.dir && open.has(path) && <ul>{rows(path, depth + 1)}</ul>}
        </li>
      );
    });

  const desktop = window.wolfrasDesktop;
  return (
    <div className="files-view">
      <div className="open-in files-toolbar">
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
      <Breadcrumb folder={location} file={file?.path ?? ''} />
      {error && <pre className="run-error">{error}</pre>}
      {state.files.length > 0 && (
        <div className="pty-tabs">
          <span className={`pty-tab ${file ? '' : 'on'}`}><button onClick={() => { state.current = ''; redraw(); }}>Files</button></span>
          {state.files.map((f) => (
            <span key={f.path} className={`pty-tab ${f.path === state.current ? 'on' : ''}`}>
              <button title={f.path} onClick={() => view(f.path)}>{f.path.split('/').at(-1)}{f.text !== f.saved && ' *'} {mark(f.path)}</button>
              <button aria-label={`Close ${f.path}`} onClick={() => close(f.path)}><X size={12} /></button>
            </span>
          ))}
        </div>
      )}
      {file ? (
        <>
          <div className="file-head">
            <strong>{file.path}</strong>
            <button className="button small" title="Mention this file in your message" onClick={() => window.dispatchEvent(new CustomEvent('wolfras-mention', { detail: file.path }))}><MessageSquarePlus size={13} /> Add to chat</button>
            {!file.saved.includes('\0') && (
              <button className="button small" onClick={() => { file.editing = !file.editing; redraw(); }}>{file.editing ? 'View' : 'Edit'}</button>
            )}
            {file.text !== file.saved && <button className="button small" onClick={() => save(file)}><Save size={13} /> Save</button>}
          </div>
          <div className="numbered">
            <pre aria-hidden="true">{lineNumbers(file.text)}</pre>
            {file.editing ? (
              <textarea
                aria-label={`Edit ${file.path}`} spellCheck={false} wrap="off" rows={file.text.split('\n').length + 1} value={file.text}
                onChange={(e) => { file.text = e.target.value; redraw(); }}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
                    e.preventDefault();
                    if (file.text !== file.saved) save(file);
                  }
                }}
              />
            ) : (
              <Markdown text={fenced(file.path, file.text)} />
            )}
          </div>
        </>
      ) : (
        <>
          <input aria-label="Filter files" placeholder="Filter files" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <ul className="tree">
            {filter.trim()
              ? matches.map((m) => <li key={m}><button onClick={() => view(m)}><FileIcon name={m} /> {m}{mark(m)}</button></li>)
              : rows('', 0)}
            {!filter.trim() && tree['']?.length === 0 && <li className="help">The folder is empty.</li>}
          </ul>
        </>
      )}
    </div>
  );
}
