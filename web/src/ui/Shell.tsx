/** The frame around the chat: top bar, icon rail, command search and the approval card. */
import { Bot, Box, FileText, Folder, Gauge, Globe, ListChecks, MessageSquare, Plug, Search, Settings as Cog, SunMoon, Terminal } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { listFiles, systemStats, type SystemStats } from '../lib/api';
import * as approval from '../lib/approval';
import { Logo, useDismiss } from './common';

export type Section = 'new' | 'chats' | 'tasks' | 'files' | 'terminal' | 'browser' | 'models' | 'tools' | 'theme' | 'settings';

export function Rail(props: { active: Section; agent: boolean; onPick: (s: Section) => void }) {
  const item = (id: Section, label: string, icon: ReactNode) => (
    <button key={id} className="rail-button" aria-label={label} title={label} aria-current={props.active === id} onClick={() => props.onPick(id)}>
      {icon}
    </button>
  );
  return (
    <nav className="rail" aria-label="Sections">
      {item('chats', 'Chats', <MessageSquare size={20} />)}
      {item('tasks', 'Tasks', <ListChecks size={20} />)}
      {props.agent && item('files', 'Files', <FileText size={20} />)}
      {item('terminal', 'Terminal', <Terminal size={20} />)}
      {item('browser', 'Browser', <Globe size={20} />)}
      {item('models', 'Models', <Box size={20} />)}
      {item('tools', 'Tools (MCP)', <Plug size={20} />)}
      <span className="grow" />
      {item('theme', 'Light or dark mode', <SunMoon size={20} />)}
      {item('settings', 'Settings', <Cog size={20} />)}
    </nav>
  );
}

/** The folder this chat's AI reads and edits. */
function FolderButton({ apiKey, folder, onFolder }: { apiKey: string; folder: string; onFolder: (folder: string) => void }) {
  const [open, setOpen] = useState(false);
  useDismiss(open, () => setOpen(false));
  const recent = (): string[] => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem('wolfras-folders') ?? '[]');
      return Array.isArray(saved) ? saved.filter((f): f is string => typeof f === 'string') : [];
    } catch {
      return [];
    }
  };
  const remember = (next: string) => {
    const all = [...new Set([next, folder, ...recent()].filter(Boolean))].slice(0, 5);
    try {
      localStorage.setItem('wolfras-folders', JSON.stringify(all));
    } catch {
      // The list is only a shortcut.
    }
  };
  // The server says whether it can work there before the chat remembers it.
  const use = (next: string) => {
    setOpen(false);
    listFiles(apiKey, next, '').then(() => { remember(next); onFolder(next); }, (e: Error) => alert(e.message));
  };
  const browse = async () => {
    const next = await window.wolfrasDesktop!.chooseFolder();
    if (next !== null) use(next);
  };
  const pick = () => {
    // The desktop app shows its own box below. It has no prompt().
    if (window.wolfrasDesktop) return setOpen(true);
    const next = prompt('Full path of the folder for this chat (leave empty for the built-in workspace):', folder);
    if (next !== null) use(next);
  };
  return (
    <>
    <button type="button" className="button" aria-label="Working folder" title={folder || 'Built-in workspace'} onClick={pick}>
      <Folder size={15} /> {folder ? folder.split(/[\\/]/).filter(Boolean).at(-1) : 'Workspace'}
    </button>
      {open && createPortal(
        <div className="backdrop" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div className="folder-box popover-anchor" role="dialog" aria-label="Wolfras AI">
            <strong>Wolfras AI</strong>
            <p className="help">Which folder should the AI work in?</p>
            {[...new Set([folder, ...recent()].filter(Boolean))].slice(0, 5).map((f) => (
              <button key={f} type="button" aria-current={f === folder} onClick={() => use(f)}>{f}{f === folder ? ' (current)' : ''}</button>
            ))}
            <button type="button" onClick={() => void browse()}>Choose a folder…<small>The AI reads and edits the files in a folder you pick.</small></button>
            <button type="button" onClick={() => use('')}>Private workspace<small>The app’s own built-in folder, apart from your projects.</small></button>
            <button type="button" className="button" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);

function Advanced(props: { apiKey: string; model: string; speed: number | null }) {
  const [open, setOpen] = useState(false);
  const [stats, setStats] = useState<SystemStats | null>(null);
  useDismiss(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const read = () => void systemStats(props.apiKey).then(setStats, () => {});
    read();
    const timer = setInterval(read, 2000);
    return () => clearInterval(timer);
  }, [open, props.apiKey]);
  return (
    <div className="popover-anchor">
      <button className="button" aria-expanded={open} onClick={() => setOpen(!open)}><Gauge size={15} /> Advanced</button>
      {open && (
        <dl className="menu stats-panel">
          <dt>Model</dt><dd>{props.model}</dd>
          <dt>CPU</dt><dd>{stats ? `${stats.cpu}%` : '…'}</dd>
          <dt>RAM</dt><dd>{stats ? `${gb(stats.ramUsed)} of ${gb(stats.ramTotal)} GB` : '…'}</dd>
          <dt>Disk free</dt><dd>{stats?.diskFree == null ? '…' : `${gb(stats.diskFree)} GB`}</dd>
          <dt>Speed</dt><dd>{props.speed ? `${props.speed.toFixed(1)} tokens/s` : 'No reply yet'}</dd>
        </dl>
      )}
    </div>
  );
}

export function TopBar(props: {
  apiKey: string;
  admin: boolean;
  agent: boolean;
  model: string;
  speed: number | null;
  busy: boolean;
  folder: string;
  onFolder: (folder: string) => void;
  onSearch: () => void;
  onStopAll: () => void;
}) {
  return (
    <header className="topbar">
      <Logo />
      <strong>Wolfras AI</strong>
      <button className="command-button" onClick={props.onSearch}><Search size={15} /> <span>Search or run a command</span><kbd>Ctrl K</kbd></button>
      <span className="grow" />
      {props.agent && <FolderButton apiKey={props.apiKey} folder={props.folder} onFolder={props.onFolder} />}
      {props.admin && <Advanced apiKey={props.apiKey} model={props.model} speed={props.speed} />}
      <button className="stop-all" disabled={!props.busy} onClick={props.onStopAll}>Stop all</button>
    </header>
  );
}

export interface Command {
  label: string;
  run: () => void;
}

export function Palette(props: { commands: Command[]; onClose: () => void }) {
  const [text, setText] = useState('');
  const found = props.commands.filter((c) => c.label.toLowerCase().includes(text.toLowerCase().trim()));
  const pick = (c: Command) => {
    props.onClose();
    c.run();
  };
  return (
    <div className="backdrop top" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="palette" role="dialog" aria-label="Command search">
        <input
          autoFocus aria-label="Command" placeholder="Type a command or a chat name" value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') props.onClose();
            if (e.key === 'Enter' && found[0]) pick(found[0]);
          }}
        />
        <ul>
          {found.slice(0, 12).map((c, i) => <li key={i}><button onClick={() => pick(c)}>{c.label}</button></li>)}
          {!found.length && <li className="help">Nothing found</li>}
        </ul>
      </div>
    </div>
  );
}

/** Replaces the browser's yes/no box: what will run, where, and three answers. */
export function ApprovalCard() {
  const request = useSyncExternalStore(approval.subscribe, approval.current);
  if (!request) return null;
  const command = typeof request.args.command === 'string' ? request.args.command : null;
  return (
    <section className="approval" aria-label="Permission request">
      <strong><Bot size={16} /> Allow the AI to use {request.name}?</strong>
      {request.chat && <span className="help">In the chat "{request.chat.title}"</span>}
      <pre>{command ?? JSON.stringify(request.args, null, 2).slice(0, 1500)}</pre>
      {approval.runsAsRoot(request.args) && <p className="term-code">Runs as root: it can reach your whole computer, even from the sandbox.</p>}
      <p className="help">{request.sandboxed ? 'Runs inside the sandbox.' : 'This acts on your computer or the internet. Read it before you allow it.'}</p>
      <div>
        <button className="allow" onClick={() => request.answer(true)}>Allow once</button>
        <button
          className="button"
          onClick={() => {
            approval.allowForTask(request);
            request.answer(true);
          }}
        >
          Allow for this task
        </button>
        <button className="button" onClick={() => request.answer(false)}>Deny</button>
      </div>
    </section>
  );
}
