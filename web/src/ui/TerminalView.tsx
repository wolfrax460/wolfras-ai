/** A terminal the user types into. Each line runs on its own; the folder carries over between them. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { runTerminal, terminalShells } from '../lib/api';

interface Entry {
  where: string;
  command: string;
  output: string;
  code: number | null | undefined;
}

// Kept outside the component, so switching tabs loses nothing and a command keeps running.
let entries: Entry[] = [];
const folders = new Map<string, string>();
let running: AbortController | null = null;
let version = 0;
const listeners = new Set<() => void>();
const changed = () => {
  version++;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));

const NAMES: Record<string, string> = { linux: 'Linux sandbox', windows: 'PowerShell', ubuntu: 'Ubuntu', kali: 'Kali' };

async function run(key: string, target: string, command: string, root: boolean, folder: string | undefined) {
  if (command.trim() === 'clear' || command.trim() === 'cls') {
    entries = [];
    return changed();
  }
  const slot = `${target} ${folder ?? ''}`;
  const entry: Entry = { where: folders.get(slot) ?? '', command, output: '', code: undefined };
  entries = [...entries.slice(-49), entry];
  running = new AbortController();
  changed();
  try {
    const end = await runTerminal(key, { target, command, cwd: folders.get(slot) ?? '', root, folder }, running.signal, (text) => {
      entry.output = (entry.output + text).slice(-20_000);
      changed();
    });
    entry.code = end.code;
    if (end.cwd) folders.set(slot, end.cwd);
  } catch (error) {
    entry.output += running.signal.aborted ? '\nStopped.' : `\n${(error as Error).message}`;
    entry.code = -1;
  }
  running = null;
  changed();
}

export function TerminalView({ apiKey, folder }: { apiKey: string; folder: string | undefined }) {
  useSyncExternalStore(subscribe, () => version);
  const [shells, setShells] = useState<string[] | null>(null);
  const [target, setTarget] = useState('');
  const [root, setRoot] = useState(false);
  const [command, setCommand] = useState('');
  const [back, setBack] = useState(0);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    terminalShells(apiKey).then((r) => setShells(r.shells), () => setShells([]));
  }, [apiKey]);
  // Braces matter: newer Chrome returns a promise here, which React would try to call.
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [version]);

  if (!shells) return <p className="help">Looking for shells…</p>;
  if (!shells.length) {
    return (
      <p className="help">
        No shell yet. For the Linux sandbox run setup-linux-sandbox.bat. For PowerShell, Ubuntu and Kali set ALLOW_HOST_SHELL=true in .env, then restart.
      </p>
    );
  }
  const shell = shells.includes(target) ? target : shells[0]!;
  const submit = () => {
    if (!command.trim() || running) return;
    setCommand('');
    setBack(0);
    void run(apiKey, shell, command, root, folder);
  };
  return (
    <div className="terminal">
      <div className="term-bar">
        <select aria-label="Shell" value={shell} onChange={(e) => setTarget(e.target.value)}>
          {shells.map((s) => <option key={s} value={s}>{NAMES[s] ?? s}</option>)}
        </select>
        {shell !== 'windows' && shell !== 'cmd' && <label><input type="checkbox" checked={root} onChange={(e) => setRoot(e.target.checked)} /> root</label>}
        <span className="grow" />
        {running && <button className="button small" onClick={() => running?.abort()}>Stop</button>}
      </div>
      <div className="term-out" aria-label="Terminal output">
        {entries.map((e, i) => (
          <div key={i}>
            <div className="term-command">{e.where} $ {e.command}</div>
            <pre>{e.output || (e.code === undefined ? 'running…' : '')}</pre>
            {!!e.code && <div className="term-code">exit code {e.code}</div>}
          </div>
        ))}
        <div ref={end} />
      </div>
      <textarea
        aria-label="Terminal command" rows={Math.min(8, command.split('\n').length)} spellCheck={false}
        placeholder="Type or paste commands. Enter runs them." value={command}
        onChange={(e) => setCommand(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
          if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !command.includes('\n')) {
            const next = Math.max(0, Math.min(entries.length, back + (e.key === 'ArrowUp' ? 1 : -1)));
            e.preventDefault();
            setBack(next);
            setCommand(next ? entries[entries.length - next]!.command : '');
          }
        }}
      />
    </div>
  );
}
