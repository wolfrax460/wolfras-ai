import { Download, MoreHorizontal, Pencil, Plus, Search, Settings as Cog, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { exportConversation } from '../lib/data';
import { allMessages } from '../lib/db';
import type { Chat } from '../lib/useChat';
import { Logo, useDismiss } from './common';

export function Sidebar(props: { chat: Chat; open: boolean; onNew: () => void; onOpen: (id: string) => void; onSettings: () => void }) {
  const { chat } = props;
  const [query, setQuery] = useState<string | null>(null);
  const [matches, setMatches] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  useDismiss(menu !== null, () => setMenu(null));

  const needle = query?.trim().toLowerCase() ?? '';
  useEffect(() => {
    if (!needle) return;
    let stale = false;
    void allMessages().then((all) => {
      if (!stale) setMatches(new Set(all.filter((m) => m.content.toLowerCase().includes(needle)).map((m) => m.conversationId)));
    });
    return () => void (stale = true);
  }, [needle, chat.conversations]);

  const list = needle ? chat.conversations.filter((c) => c.title.toLowerCase().includes(needle) || matches.has(c.id)) : chat.conversations;

  const commit = () => {
    if (renaming) void chat.rename(renaming.id, renaming.title);
    setRenaming(null);
  };

  return (
    <aside className={`sidebar ${props.open ? 'open' : ''}`}>
      <div className="logo"><Logo /></div>
      <button className="nav" onClick={props.onNew}><Plus size={16} /> New</button>
      {query === null ? (
        <button className="nav" onClick={() => setQuery('')}><Search size={16} /> Search</button>
      ) : (
        <label className="nav search">
          <Search size={16} />
          <input
            autoFocus placeholder="Search conversations" aria-label="Search conversations" value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setQuery(null)}
            onBlur={() => !query && setQuery(null)}
          />
        </label>
      )}
      <button className="nav" onClick={props.onSettings}><Cog size={16} /> Settings</button>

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
                <button className="title" onClick={() => props.onOpen(c.id)}>{c.title}</button>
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
    </aside>
  );
}
