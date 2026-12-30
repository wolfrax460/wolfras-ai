/** What the AI is doing: changed files, commands, pages and every tool call. */
import { Maximize2, Minimize2, X } from 'lucide-react';
import { useState } from 'react';
import { openAgentBrowser, type ConnectorView, type FileChange } from '../lib/api';
import { ClaudeView } from './ClaudeView';
import { diff } from '../lib/diff';
import { FilesView } from './FilesView';
import { Terminals } from './Terminals';
import { TerminalView } from './TerminalView';
import type { Step } from '../lib/activity';

export type LiveTab = 'Claude' | 'Code' | 'Files' | 'Terminal' | 'Browser' | 'Log';
export type ToolStep = Extract<Step, { kind: 'tool' }>;

const SHELL = new Set(['run_command', 'run_code', 'run_javascript', 'command_output', 'stop_command']);
const WEB = new Set(['browser_open', 'browser_read', 'browser_click', 'browser_type', 'fetch_page', 'web_search', 'http_request']);

const argument = (step: ToolStep) => {
  try {
    const a = JSON.parse(step.args || '{}') as Record<string, unknown>;
    return String(a.command ?? a.code ?? a.url ?? a.query ?? a.path ?? a.description ?? '');
  } catch {
    return '';
  }
};

function Runs({ steps, empty }: { steps: ToolStep[]; empty: string }) {
  if (!steps.length) return <p className="help">{empty}</p>;
  return (
    <>
      {steps.map((s) => (
        <div key={s.id} className="run">
          <div className="run-head">{s.name} {argument(s)}</div>
          <pre>{s.result ?? 'working…'}</pre>
        </div>
      ))}
    </>
  );
}

export function LiveView(props: {
  apiKey: string;
  /** Files and the terminal are the owner's only. */
  admin: boolean;
  folder: string | undefined;
  shownFolder: string;
  tab: LiveTab;
  onTab: (t: LiveTab) => void;
  onClose: () => void;
  steps: ToolStep[];
  changes: FileChange[];
  /** Shown as the location when the chat uses the app's own workspace. */
  defaultFolder: string;
  claude: ConnectorView | null;
  onClaudeSettings: () => void;
  file: { path: string; text: string } | null;
  onCloseFile: () => void;
  used: number | null;
  size: number | null;
}) {
  const [picked, setPicked] = useState('');
  const [wide, setWide] = useState(false);
  const [problem, setProblem] = useState('');
  const change = props.changes.find((c) => c.path === picked) ?? props.changes.at(-1);
  return (
    <section className={`live ${wide ? 'wide' : ''}`} aria-label="Live view">
      <div className="live-tabs" role="tablist">
        {(['Claude', 'Code', 'Files', 'Terminal', 'Browser', 'Log'] as const).filter((t) => props.admin || (t !== 'Files' && t !== 'Claude')).map((t) => (
          <button key={t} role="tab" aria-selected={props.tab === t} onClick={() => props.onTab(t)}>{t}</button>
        ))}
        <span className="grow" />
        <button aria-label={wide ? 'Narrower panel' : 'Wider panel'} title={wide ? 'Narrower' : 'Wider'} onClick={() => setWide(!wide)}>{wide ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
        <button aria-label="Hide live view" title="Hide" onClick={props.onClose}><X size={16} /></button>
      </div>
      <div className="live-body">
        {props.tab === 'Claude' && props.admin && <ClaudeView apiKey={props.apiKey} view={props.claude} onSettings={props.onClaudeSettings} />}
        {props.tab === 'Code' &&
          (props.file ? (
            <>
              <div className="file-head"><strong>{props.file.path}</strong><button className="button small" onClick={props.onCloseFile}>Back to changes</button></div>
              <pre className="source">{props.file.text}</pre>
            </>
          ) : change ? (
            <>
              <div className="file-head">
                <select aria-label="Changed file" value={change.path} onChange={(e) => setPicked(e.target.value)}>
                  {props.changes.map((c) => <option key={c.path}>{c.path}</option>)}
                </select>
                <span className="help">{props.changes.length} changed</span>
              </div>
              <div className="diff">
                {diff(change.before ?? '', change.after).map((l, i) => (
                  <div key={i} className={l.kind === '+' ? 'added' : l.kind === '-' ? 'removed' : ''}>{l.kind === '…' ? '⋯' : `${l.kind} ${l.text}`}</div>
                ))}
              </div>
            </>
          ) : (
            <p className="help">Files the AI changes show up here.</p>
          ))}
        {props.tab === 'Files' && props.admin && <FilesView apiKey={props.apiKey} folder={props.folder} shown={props.shownFolder} location={props.shownFolder || props.defaultFolder} changed={[
          ...props.changes.map((c) => c.path),
          // What Claude changed in this same folder.
          ...(props.claude?.activity ?? []).filter((a) => a.change && a.folder === props.shownFolder).map((a) => a.detail),
        ]} />}
        {props.tab === 'Terminal' && (
          <>
            <details className="ai-runs" open={!props.admin || (!window.wolfrasDesktop && props.steps.some((s) => SHELL.has(s.name)))}>
              <summary>Commands the AI ran</summary>
              <Runs steps={props.steps.filter((s) => SHELL.has(s.name))} empty="Commands the AI runs show up here." />
            </details>
            {props.admin && (window.wolfrasDesktop
              ? <Terminals api={window.wolfrasDesktop.terminal} folder={props.shownFolder} />
              : <TerminalView apiKey={props.apiKey} folder={props.folder} />)}
          </>
        )}
        {props.tab === 'Browser' && (
          <>
            {props.admin && (
              <>
                <button className="button small" onClick={() => void openAgentBrowser(props.apiKey).then(() => setProblem(''), (e: Error) => setProblem(e.message))}>Open the AI's browser to sign in</button>
                <p className="help">This browser has its own profile, separate from yours. The AI can use only the accounts you sign into there, and the sign-ins are saved with the app.</p>
                {problem && <pre className="run-error">{problem}</pre>}
              </>
            )}
            <Runs steps={props.steps.filter((s) => WEB.has(s.name))} empty="Pages the AI reads show up here." />
          </>
        )}
        {props.tab === 'Log' &&
          (props.steps.length ? (
            <ol className="log">{props.steps.map((s) => <li key={s.id}><strong>{s.name}</strong> {argument(s).slice(0, 120)}</li>)}</ol>
          ) : (
            <p className="help">Every tool call of this chat is listed here.</p>
          ))}
      </div>
      <div className="memory">
        <div><span>Context used</span><span>{props.used === null ? 'No reply yet' : `${(props.used / 1000).toFixed(1)}k${props.size ? ` of ${Math.round(props.size / 1024)}k` : ''}`}</span></div>
        <span className="bar"><span style={{ width: `${props.used && props.size ? Math.min(100, (props.used / props.size) * 100) : 0}%` }} /></span>
      </div>
    </section>
  );
}
