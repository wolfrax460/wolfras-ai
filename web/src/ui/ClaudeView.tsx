/** A chat with Claude on claude.ai, with everything it does on this computer in between. */
import { Copy, ImagePlus, SendHorizontal, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Step } from '../lib/activity';
import { messageClaude, type ConnectorView } from '../lib/api';
import { readImage } from '../lib/files';
import { copyText } from './common';
import { Activity } from './Messages';
import { Markdown } from './Markdown';

// The label while a run of work is still going. Once it's done, the shared Activity component
// summarizes it itself (the same wording the main chat uses for these same tool names).
const NOW: Record<string, string> = {
  list_folders: 'Looking at the shared folders', list_files: 'Listing files', search_files: 'Searching files', read_file: 'Reading a file',
  write_file: 'Writing a file', edit_file: 'Editing a file', run_command: 'Running a command',
};

/** Typed once in claude.ai to start the conversation from here. */
export const STARTER =
  'Use the Wolfras tools and listen to me there: call wait_for_message, do what my message asks in my shared folders, answer with reply_to_user, then wait again.';

type Run = ConnectorView['activity'][number];

// Kept outside the component, so half-typed text survives switching tabs.
let draft = '';

/** Turns runs of work into the same step shape the main Wolfras AI chat uses, so it reads the same way. */
function toStep(a: Run): Step {
  return {
    kind: 'tool',
    id: String(a.id),
    name: a.tool,
    args: [a.folder, a.detail].filter(Boolean).join('\n'),
    result: a.change ? undefined : a.state === 'waiting for you' ? 'Answer the box on your screen.' : a.state === 'working' ? undefined : a.result,
    diff: a.change ? { before: a.change.before, after: a.change.after } : undefined,
  };
}

type Item = { id: number; steps?: Run[]; message?: ConnectorView['messages'][number] };

export function ClaudeView({ apiKey, view, onSettings }: { apiKey: string; view: ConnectorView | null; onSettings: () => void }) {
  const [text, setText] = useState(draft);
  const [image, setImage] = useState<string | null>(null);
  const [sent, setSent] = useState<ConnectorView['messages']>([]);
  const [problem, setProblem] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const pick = useRef<HTMLInputElement>(null);
  // What was just sent shows at once, before the next look at the server.
  const messages = view ? [...view.messages, ...sent.filter((s) => !view.messages.some((m) => m.id === s.id))] : [];
  const timeline: { id: number; run?: Run; message?: ConnectorView['messages'][number] }[] = view
    ? [...view.activity.map((a) => ({ id: a.id, run: a })), ...messages.map((m) => ({ id: m.id, message: m }))].sort((a, b) => a.id - b.id)
    : [];
  // Consecutive runs of work between messages become one collapsible activity, same as a reply's tool steps.
  const items: Item[] = [];
  for (const entry of timeline) {
    if (entry.run) {
      const last = items.at(-1);
      if (last?.steps) last.steps.push(entry.run);
      else items.push({ id: entry.id, steps: [entry.run] });
    } else {
      items.push({ id: entry.id, message: entry.message });
    }
  }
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
    if (!value && !image) return;
    const photo = image ? { mimeType: 'image/jpeg', data: image.split(',')[1] ?? '' } : undefined;
    void messageClaude(apiKey, value, photo).then(
      (v) => {
        setSent(v.messages);
        setProblem('');
        type('');
        setImage(null);
      },
      (e: Error) => setProblem(e.message),
    );
  };
  const attach = async (file: File | undefined) => {
    if (!file) return;
    try {
      setImage(await readImage(file));
      setProblem('');
    } catch (e) {
      setProblem((e as Error).message);
    }
  };

  return (
    <div className="claude-view">
      <div className="claude-status">
        <span role="status" className="claude-dot-row">
          <span className={`claude-dot ${view.settings.enabled && view.listening ? 'on' : view.settings.enabled ? 'idle' : 'off'}`} aria-hidden="true" />
          {!view.settings.enabled ? 'Claude is not connected to this computer.' : view.listening ? `${view.status} · Claude is listening` : view.status === 'Connected' ? 'Waiting for Claude' : view.status}
        </span>
        <button className="button small" onClick={onSettings}>Set up</button>
      </div>
      <div className="claude-timeline">
        {!items.length && <p className="help">Your messages, Claude's answers and everything it reads, changes or runs show up here.</p>}
        {items.map((item, i) => {
          if (item.message) {
            const m = item.message;
            return (
              <div key={item.id} className={`bubble ${m.from}`}>
                {m.image && <img className="thumb" src={`data:${m.image.mimeType};base64,${m.image.data}`} alt="" />}
                {m.from === 'claude' ? <Markdown text={m.text} /> : m.text ? <p>{m.text}</p> : null}
                {m.from === 'you' && <span className="help">{m.read ? 'Claude has it' : 'Waiting for Claude'}</span>}
              </div>
            );
          }
          const runs = item.steps!;
          const newest = i === items.length - 1;
          const open = runs.find((r) => r.state === 'working' || r.state === 'waiting for you');
          const live = newest && open ? { label: open.state === 'waiting for you' ? 'Answer the box on your screen.' : (NOW[open.tool] ?? open.tool), since: open.time } : undefined;
          return <Activity key={item.id} steps={runs.map(toStep)} showWork={newest} live={live} />;
        })}
        <div ref={end} />
      </div>
      {view.settings.enabled && !view.listening && (
        <div className="claude-hint">
          <span className="help">In claude.ai, send this once:</span>
          <button className="button small" onClick={() => void copyText(STARTER)}><Copy size={13} /> Copy message</button>
        </div>
      )}
      {problem && <pre className="run-error">{problem}</pre>}
      {image && (
        <div className="attachments">
          <span className="attachment">
            <img className="thumb" src={image} alt="" />
            <button type="button" aria-label="Remove photo" onClick={() => setImage(null)}><X size={12} /></button>
          </span>
        </div>
      )}
      <form className="claude-compose" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <input
          ref={pick} type="file" accept="image/*" hidden
          onChange={(e) => { void attach(e.target.files?.[0]); e.target.value = ''; }}
        />
        <button type="button" className="button" aria-label="Attach a photo" disabled={!view.settings.enabled} onClick={() => pick.current?.click()}><ImagePlus size={16} /></button>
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
        <button type="submit" className="button" aria-label="Send to Claude" disabled={!view.settings.enabled || (!text.trim() && !image)}><SendHorizontal size={16} /></button>
      </form>
    </div>
  );
}
