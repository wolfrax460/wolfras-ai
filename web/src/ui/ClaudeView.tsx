/** A chat with Claude on claude.ai, with everything it does on this computer in between. */
import { Copy, SendHorizontal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { messageClaude, type ConnectorView } from '../lib/api';
import { diff } from '../lib/diff';
import { copyText } from './common';
import { Markdown } from './Markdown';

const WHAT: Record<string, string> = {
  list_folders: 'Looked at the shared folders', list_files: 'Listed', search_files: 'Searched for', read_file: 'Read',
  write_file: 'Write', edit_file: 'Edit', run_command: 'Command',
};

/** Typed once in claude.ai to start the conversation from here. */
export const STARTER =
  'Use the Wolfras tools and listen to me there: call wait_for_message, do what my message asks in my shared folders, answer with reply_to_user, then wait again.';

type Step = ConnectorView['activity'][number];

// Kept outside the component, so half-typed text survives switching tabs.
let draft = '';

export function ClaudeView({ apiKey, view, onSettings }: { apiKey: string; view: ConnectorView | null; onSettings: () => void }) {
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const [text, setText] = useState(draft);
  const [sent, setSent] = useState<ConnectorView['messages']>([]);
  const [problem, setProblem] = useState('');
  const end = useRef<HTMLDivElement>(null);
  // What was just sent shows at once, before the next look at the server.
  const messages = view ? [...view.messages, ...sent.filter((s) => !view.messages.some((m) => m.id === s.id))] : [];
  const items = view ? [...view.activity.map((a) => ({ id: a.id, step: a, message: undefined })), ...messages.map((m) => ({ id: m.id, step: undefined, message: m }))].sort((a, b) => a.id - b.id) : [];
  const last = items.at(-1)?.id;
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [last]);

  if (!view) return <p className="help">Loading…</p>;

  const type = (value: string) => {
    draft = value;
    setText(value);
  };
  const send = () => {
    const value = text.trim();
    if (!value) return;
    void messageClaude(apiKey, value).then(
      (v) => {
        setSent(v.messages);
        setProblem('');
        type('');
      },
      (e: Error) => setProblem(e.message),
    );
  };

  const step = (a: Step, newest: boolean) => {
    // The newest entry and anything that changed a file or ran a command start open.
    const shown = open[a.id] ?? (newest || a.tool === 'run_command' || !!a.change);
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
  };

  return (
    <div className="claude-view">
      <div className="claude-status">
        <span role="status">{!view.settings.enabled ? 'Claude is not connected to this computer.' : view.listening ? `${view.status} · Claude is listening` : view.status}</span>
        <button className="button small" onClick={onSettings}>Set up</button>
      </div>
      <div className="claude-timeline">
        {!items.length && <p className="help">Your messages, Claude's answers and everything it reads, changes or runs show up here.</p>}
        {items.map((item, i) =>
          item.step ? step(item.step, i === items.length - 1) : (
            <div key={item.id} className={`bubble ${item.message!.from}`}>
              {item.message!.from === 'claude' ? <Markdown text={item.message!.text} /> : <p>{item.message!.text}</p>}
              {item.message!.from === 'you' && <span className="help">{item.message!.read ? 'Claude has it' : 'Waiting for Claude'}</span>}
            </div>
          ),
        )}
        <div ref={end} />
      </div>
      {view.settings.enabled && !view.listening && (
        <div className="claude-hint">
          <span className="help">Claude is not listening. In claude.ai, send this once:</span>
          <button className="button small" onClick={() => void copyText(STARTER)}><Copy size={13} /> Copy message</button>
        </div>
      )}
      {problem && <pre className="run-error">{problem}</pre>}
      <form className="claude-compose" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <textarea
          aria-label="Message Claude" rows={2} placeholder="Message Claude…" value={text} disabled={!view.settings.enabled}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        <button type="submit" className="button" aria-label="Send to Claude" disabled={!view.settings.enabled || !text.trim()}><SendHorizontal size={16} /></button>
      </form>
    </div>
  );
}
