/** The AI's own browser shown in the panel: the owner can browse and sign in here too. */
import { ArrowLeft, ArrowRight, Download, Globe, Power, RotateCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { browserExport, browserInput, browserView, type BrowserView as View } from '../lib/api';

const KEYS = new Set(['Enter', 'Backspace', 'Delete', 'Tab', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

export function BrowserView({ apiKey }: { apiKey: string }) {
  const [view, setView] = useState<View | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const bar = useRef<HTMLInputElement>(null);
  /** Actions reach the page one at a time, in the order they were made. */
  const last = useRef(Promise.resolve());

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      await browserView(apiKey).then((v) => live && setView(v), () => {});
      if (live) timer = setTimeout(read, 800);
    };
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [apiKey]);

  // The address bar is how you browse here: ready to type in as soon as the panel opens.
  useEffect(() => {
    if (!view) bar.current?.focus();
  }, [!!view]);

  const act = (action: object, slow = false) => {
    if (slow) setBusy(true);
    last.current = last.current.then(() =>
      browserInput(apiKey, action).then(
        (v) => (setView(v), setProblem('')),
        (e: Error) => setProblem(e.message),
      ).finally(() => slow && setBusy(false)),
    );
  };

  const start = () => act({ type: 'go', url: 'https://duckduckgo.com/' }, true);
  const open = !!view?.open;

  const clearData = () => {
    if (confirm('Sign out and clear the data of the built-in browser? Your own Edge and Chrome are not touched.')) act({ type: 'clear' }, true);
  };

  const exportData = async () => {
    if (!confirm('The export holds your saved sign-ins and cookies from the built-in browser. Anyone who gets the file may be able to use your accounts. Export it?')) return;
    setExporting(true);
    setProblem('');
    try {
      const blob = await browserExport(apiKey);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'wolfras-browser-data.zip';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="browser">
      <form
        className="browser-bar"
        onSubmit={(e) => {
          e.preventDefault();
          if (typed?.trim()) act({ type: 'go', url: typed }, true);
          setTyped(null);
          (document.activeElement as HTMLElement | null)?.blur();
        }}
      >
        <button type="button" aria-label="Back" title="Back" disabled={!open} onClick={() => act({ type: 'back' }, true)}><ArrowLeft size={15} /></button>
        <button type="button" aria-label="Forward" title="Forward" disabled={!open} onClick={() => act({ type: 'forward' }, true)}><ArrowRight size={15} /></button>
        <button type="button" aria-label="Reload" title="Reload" disabled={!open} onClick={() => act({ type: 'reload' }, true)}><RotateCw size={14} /></button>
        <input
          aria-label="Search or enter a URL" placeholder="Search or enter a URL" spellCheck={false}
          ref={bar}
          value={typed ?? (open ? view!.url! : '')}
          onFocus={(e) => (setTyped(e.target.value), e.target.select())}
          onBlur={() => setTyped(null)}
          onChange={(e) => setTyped(e.target.value)}
        />
        <button type="button" aria-label="Close browser" title="Close the browser" disabled={!open} onClick={() => act({ type: 'close' })}><Power size={14} /></button>
      </form>
      {(view?.paused || view?.active) && (
        <div className="browser-ai" role="status">
          <span>{view.paused ? 'You have control. The AI is paused.' : 'AI is browsing'}</span>
          <button type="button" className="button small" onClick={() => act({ type: view.paused ? 'resume' : 'pause' })}>{view.paused ? 'Let AI continue' : 'Take over'}</button>
        </div>
      )}
      {problem && <pre className="run-error" role="alert">{problem}</pre>}
      {busy && <p className="help" role="status">Loading…</p>}
      <div className="browser-tools">
        <label className="browser-pick">
          Browser
          <select aria-label="Browser" value={view?.choice ?? 'auto'} onChange={(e) => act({ type: 'use', choice: e.target.value })}>
            <option value="auto">Automatic (Edge, then Chrome)</option>
            <option value="edge">Microsoft Edge</option>
            <option value="chrome">Google Chrome</option>
          </select>
        </label>
        <button type="button" className="button small" onClick={exportData} disabled={exporting}><Download size={13} /> {exporting ? 'Exporting…' : 'Export data'}</button>
        <button type="button" className="button small" onClick={clearData} disabled={busy}>Clear data</button>
      </div>
      {open && view!.image ? (
        <img
          className="browser-page" tabIndex={0} alt={view!.title || 'Web page'} src={`data:image/jpeg;base64,${view!.image}`} draggable={false}
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            e.currentTarget.focus();
            act({ type: 'click', x: ((e.clientX - box.left) / box.width) * view!.width!, y: ((e.clientY - box.top) / box.height) * view!.height! });
          }}
          onWheel={(e) => act({ type: 'scroll', dy: e.deltaY })}
          onKeyDown={(e) => {
            const combo = e.ctrlKey || e.metaKey;
            // Paste arrives as its own event, with the text.
            if (combo && e.key.toLowerCase() === 'v') return;
            if (combo && /^[acxz]$/i.test(e.key)) act({ type: 'key', key: `Control+${e.key.toLowerCase()}` });
            else if (KEYS.has(e.key)) act({ type: 'key', key: e.shiftKey ? `Shift+${e.key}` : e.key });
            else if (!combo && e.key.length === 1) act({ type: 'text', text: e.key });
            else return;
            e.preventDefault();
          }}
          onPaste={(e) => act({ type: 'text', text: e.clipboardData.getData('text') })}
        />
      ) : (
        <div className="browser-empty">
          <Globe size={30} />
          <strong>Type above to search or go to a page</strong>
          <button className="button small" onClick={start} disabled={busy}>Or open a blank page</button>
          <div className="browser-links">
            {[['DuckDuckGo', 'https://duckduckgo.com/'], ['Google', 'https://www.google.com/'], ['GitHub', 'https://github.com/'], ['Wikipedia', 'https://www.wikipedia.org/']].map(([name, url]) => (
              <button key={name} type="button" className="button small" disabled={busy} onClick={() => act({ type: 'go', url }, true)}>{name}</button>
            ))}
          </div>
        </div>
      )}
      <p className="help">Shared with the AI, including sites you sign in to here. Your own Edge and Chrome stay private.</p>
      <details className="help">
        <summary>Learn more</summary>
        Sign in here once and the sign-in is kept. Pages on this computer or your home network are blocked.
      </details>
      {!!view?.history?.length && (
        <div className="browser-history">
          <strong>Pages the AI read</strong>
          {view.history.map((h, i) => <button key={i} type="button" title={h.url} onClick={() => act({ type: 'go', url: h.url }, true)}>{h.title || h.url}</button>)}
        </div>
      )}
    </div>
  );
}
