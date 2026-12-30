/** Tabs of real terminals (desktop app only). Each one stays alive when the panel is closed. */
import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

type Api = NonNullable<Window['wolfrasDesktop']>['terminal'];

interface Tab {
  id: number;
  label: string;
  key: number | null;
  screen: HTMLDivElement;
  term: Terminal;
  fit: FitAddon;
}

// Kept outside the component, so switching panels or chats does not end a shell.
const tabs: Tab[] = [];
let active = 0;
let count = 0;
let listening = false;
let redraw = () => {};
/** Output that arrived before the number of its shell was known (usually the first prompt). */
const early = new Map<number, string>();

function listen(api: Api) {
  if (listening) return;
  listening = true;
  api.onData((key, data) => {
    const tab = tabs.find((t) => t.key === key);
    if (tab) tab.term.write(data);
    else early.set(key, (early.get(key) ?? '') + data);
  });
  api.onExit((key, code) => {
    const tab = tabs.find((t) => t.key === key);
    if (!tab) return;
    tab.key = null;
    tab.term.write(`\r\n[The shell ended with code ${code}. Close this tab and open a new one.]\r\n`);
  });
}

async function add(api: Api, shell: { id: string; label: string }, folder: string) {
  listen(api);
  const term = new Terminal({
    fontFamily: "Consolas, 'Cascadia Mono', ui-monospace, monospace",
    fontSize: 13,
    cursorBlink: true,
    theme: { background: '#0b1020' },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const screen = document.createElement('div');
  screen.className = 'pty';
  const tab: Tab = { id: ++count, label: shell.label, key: null, screen, term, fit };
  tabs.push(tab);
  active = tab.id;
  // Ctrl+C copies when text is selected, as in Windows Terminal; Ctrl+V pastes.
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown' || !e.ctrlKey) return true;
    if (e.key === 'c' && term.hasSelection()) {
      void navigator.clipboard.writeText(term.getSelection());
      return false;
    }
    return e.key !== 'v';
  });
  redraw();
  // Wait until the screen is on the page, so the shell starts at the right size.
  await new Promise((done) => requestAnimationFrame(done));
  term.write(`Starting ${shell.label}…\r\n`);
  const opened = await api.open(shell.id, folder, term.cols, term.rows);
  if (opened.key === undefined) return term.write(`\r\n${(opened.error ?? 'Could not start').replace(/\n/g, '\r\n')}\r\n`);
  if (!tabs.includes(tab)) return api.kill(opened.key);
  tab.key = opened.key;
  term.reset();
  term.onData((data) => tab.key !== null && api.write(tab.key, data));
  term.onResize(({ cols, rows }) => tab.key !== null && api.resize(tab.key, cols, rows));
  term.write(early.get(opened.key) ?? '');
  early.delete(opened.key);
}

function close(api: Api, tab: Tab) {
  if (tab.key !== null) api.kill(tab.key);
  tab.term.dispose();
  tab.screen.remove();
  tabs.splice(tabs.indexOf(tab), 1);
  if (active === tab.id) active = tabs.at(-1)?.id ?? 0;
  redraw();
}

export function Terminals({ api, folder }: { api: Api; folder: string }) {
  const [, setVersion] = useState(0);
  const [shells, setShells] = useState<{ id: string; label: string }[]>([]);
  const [menu, setMenu] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  redraw = () => setVersion((v) => v + 1);

  useEffect(() => {
    void api.shells().then(setShells);
  }, [api]);

  const tab = tabs.find((t) => t.id === active);
  useEffect(() => {
    const box = host.current;
    if (!box || !tab) return;
    box.replaceChildren(tab.screen);
    if (!tab.term.element) tab.term.open(tab.screen);
    const size = () => {
      if (box.clientWidth && box.clientHeight) tab.fit.fit();
    };
    size();
    tab.term.focus();
    const watch = new ResizeObserver(size);
    watch.observe(box);
    return () => watch.disconnect();
  }, [tab]);

  return (
    <div className="terminals">
      <div className="pty-tabs">
        {tabs.map((t) => (
          <span key={t.id} className={`pty-tab ${t.id === active ? 'on' : ''}`}>
            <button onClick={() => { active = t.id; redraw(); }}>{t.label}</button>
            <button aria-label={`Close ${t.label}`} onClick={() => close(api, t)}><X size={12} /></button>
          </span>
        ))}
        <button className="button small" aria-label="New terminal" aria-expanded={menu} onClick={() => setMenu(!menu)}><Plus size={13} /></button>
      </div>
      {(menu || !tabs.length) && (
        <div className="pty-menu" role="menu" aria-label="Shells">
          {shells.map((s) => (
            <button key={s.id} role="menuitem" className="button small" onClick={() => { setMenu(false); void add(api, s, folder); }}>{s.label}</button>
          ))}
        </div>
      )}
      <div className="pty-host" ref={host} />
      {!tabs.length && <p className="help">These are your computer's own shells. They start in this chat's folder. What you type here is not shown to the AI.</p>}
    </div>
  );
}
