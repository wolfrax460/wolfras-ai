import { Download, FileText, MoreHorizontal, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { agentCall } from '../lib/api';
import { exportConversation } from '../lib/data';
import { allMessages } from '../lib/db';
import type { Chat } from '../lib/useChat';
import { useDismiss } from './common';

export interface Queued {
  id: string;
  text: string;
  label: string;
}

interface Props {
  chat: Chat;
  panel: 'chats' | 'tasks' | 'files';
  /** What each running reply is doing right now. */
  running: { id: string; status: string; steps: { done: number; total: number } | null }[];
  queue: Queued[];
  finished: string[];
  apiKey: string;
  folder: string | undefined;
  onNew: () => void;
  onOpen: (id: string) => void;
  onUnqueue: (id: string) => void;
  onFile: (path: string) => void;
}

function Files({ apiKey, folder, onFile }: { apiKey: string; folder: string | undefined; onFile: (path: string) => void }) {
  const [files, setFiles] = useState<string[] | null>(null);
  const load = () => void agentCall(apiKey, 'list_files', {}, false, undefined, folder).then((r) => setFiles(r.text && r.text !== 'Nothing found' ? r.text.split('\n') : []), () => setFiles([]));
  useEffect(load, [apiKey, folder]);
  return (
    <>
      <h2>Files <button className="button small" onClick={load}>Refresh</button></h2>
      <ul className="files">
        {files?.map((f) => <li key={f}><button className="title" onClick={() => onFile(f)}><FileText size={13} /> {f}</button></li>)}
        {files && !files.length && <li className="help">The folder is empty.</li>}
      </ul>
    </>
  );
}

export function Sidebar(props: Props) {
  const { chat } = props;
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  useDismiss(menu !== null, () => setMenu(null));

  const needle = query.trim().toLowerCase();
  useEffect(() => {
    if (!needle) return;
    let stale = false;
    void allMessages().then((all) => {
      if (!stale) setMatches(new Set(all.filter((m) => m.content.toLowerCase().includes(needle)).map((m) => m.conversationId)));
    });
    return () => void (stale = true);
  }, [needle, chat.conversations]);

  const list = needle ? chat.conversations.filter((c) => c.title.toLowerCase().includes(needle) || matches.has(c.id)) : chat.conversations;
  const title = (id: string) => chat.conversations.find((c) => c.id === id)?.title ?? 'Conversation';

  const commit = () => {
    if (renaming) void chat.rename(renaming.id, renaming.title);
    setRenaming(null);
  };

  return (
    <aside className="sidebar">
      <button className="new-task" onClick={props.onNew}><Plus size={16} /> New task</button>

      {props.running.length > 0 && (
        <>
          <h2>Running</h2>
          {props.running.map((r) => {
            const percent = r.steps ? Math.round((r.steps.done / r.steps.total) * 100) : null;
            return (
              <button key={r.id} className="running-card" onClick={() => props.onOpen(r.id)}>
                <span className="running-top">
                  <strong>{title(r.id)}</strong>
                  {r.steps && <span className="count">{r.steps.done} / {r.steps.total}</span>}
                </span>
                <span className="running-bottom">
                  <span className="help">{r.status}</span>
                  {percent !== null && <span className="count">{percent}%</span>}
                </span>
                <span className={`bar ${percent === null ? 'moving' : ''}`}><span style={{ width: `${percent ?? 30}%` }} /></span>
              </button>
            );
          })}
        </>
      )}
      {props.queue.length > 0 && (
        <>
          <h2>Queue</h2>
          {props.queue.map((q) => (
            <div key={q.id} className="queued">
              <span>{q.text || 'Attached files'}<small>{q.label}</small></span>
              <button aria-label={`Remove from queue: ${q.text}`} onClick={() => props.onUnqueue(q.id)}><X size={14} /></button>
            </div>
          ))}
        </>
      )}

      {props.panel === 'files' && <Files apiKey={props.apiKey} folder={props.folder} onFile={props.onFile} />}
      {props.panel === 'tasks' && (
        <>
          <h2>Finished since you opened the app</h2>
          <ul>
            {props.finished.map((id) => <li key={id}><button className="title" onClick={() => props.onOpen(id)}>{title(id)}</button></li>)}
            {!props.finished.length && <li className="help">Nothing yet.</li>}
          </ul>
        </>
      )}
      {props.panel === 'chats' && (
        <>
          <input className="search-box" placeholder="Search conversations" aria-label="Search conversations" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQuery('')} />
          <h2>Recent conversations</h2>
          <ul>
            {list.map((c) => (
              <li key={c.id} className={`${c.id === chat.current?.id ? 'current' : ''} popover-anchor`}>
                {renaming?.id === c.id ? (
                  <input
                    autoFocus aria-label="Conversation name" value={renaming.title}
                    onChange={(e) => setRenaming({ id: c.id, title: e.target.value })}
                    onBlur={commit}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commit();
                      if (e.key === 'Escape') setRenaming(null);
                    }}
                  />
                ) : (
                  <>
                    <button className="title" title={c.folder || undefined} onClick={() => props.onOpen(c.id)}>
                      {c.title}
                      <small aria-hidden="true">{new Date(c.updatedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</small>
                      {c.folder && !/[\\/]wolfras-workspaces[\\/]/.test(c.folder) && <small>{c.folder.split(/[\\/]/).filter(Boolean).at(-1)}</small>}
                    </button>
                    <button className="more" aria-label={`Options for ${c.title}`} onClick={() => setMenu(menu === c.id ? null : c.id)}>
                      <MoreHorizontal size={16} />
                    </button>
                  </>
                )}
                {menu === c.id && (
                  <div className="menu" role="menu">
                    <button role="menuitem" onClick={() => { setRenaming({ id: c.id, title: c.title }); setMenu(null); }}><Pencil size={14} /> Rename</button>
                    <button role="menuitem" onClick={() => { void exportConversation(c.id); setMenu(null); }}><Download size={14} /> Export</button>
                    <button
                      role="menuitem" className="danger"
                      onClick={() => {
                        setMenu(null);
                        if (confirm(`Delete "${c.title}"?`)) void chat.remove(c.id);
                      }}
                    >
                      <Trash2 size={14} /> Delete
                    </button>
                  </div>
                )}
              </li>
            ))}
            {needle && !list.length && <li className="help">No matches</li>}
          </ul>
        </>
      )}
    </aside>
  );
}
