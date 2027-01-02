import { ChevronLeft, ChevronRight, Copy, FileText, Pencil, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { duration, liveLabel, segmentsOf, summary, type Step } from '../lib/activity';
import { diff as diffLines } from '../lib/diff';
import { siblingsOf } from '../lib/tree';
import type { Attachment, Message } from '../lib/types';
import type { Chat } from '../lib/useChat';
import { mediaBlob } from '../lib/api';
import { copyText } from './common';
import { Markdown } from './Markdown';

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="elapsed">{duration(now - since)}</span>;
}

/**
 * One line for a run of work. While live it shows the current step; afterwards a summary.
 * It follows "show work in progress" until the user opens or closes it by hand.
 */
export function Activity(props: { steps: Step[]; live?: { label: string; since: number }; showWork: boolean }) {
  const { steps, live } = props;
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = steps.length > 0 && (choice ?? (!!live && props.showWork));
  return (
    <div className="activity">
      <button aria-expanded={open} disabled={!steps.length} onClick={() => setChoice(!open)}>
        {live && <span className="spinner" aria-hidden><i /><i /><i /></span>}
        <span className={live ? 'label working' : 'label'}>{live ? live.label : summary(steps)}</span>
        {live && <Elapsed since={live.since} />}
        {steps.length > 0 && <ChevronRight size={14} className={open ? 'turned' : ''} />}
      </button>
      {open && (
        <div className="activity-body">
          {steps.map((step) =>
            step.kind === 'thought' ? (
              <Markdown key={step.id} text={step.text} />
            ) : (
              <div key={step.id}>
                <strong>{step.name}</strong>
                <pre>{step.args || '{}'}</pre>
                {step.diff ? (
                  <div className="diff">
                    {diffLines(step.diff.before, step.diff.after).map((l, n) => (
                      <div key={n} className={l.kind === '+' ? 'added' : l.kind === '-' ? 'removed' : ''}>{l.kind === '…' ? '⋯' : `${l.kind} ${l.text}`}</div>
                    ))}
                  </div>
                ) : (
                  step.result !== undefined && <pre>{step.result}</pre>
                )}
              </div>
            ),
          )}
        </div>
      )}
    </div>
  );
}

export function AttachmentView({ a }: { a: Attachment }) {
  if (a.kind === 'image') return <img className="thumb" src={a.images?.[0]} alt={a.name} />;
  if (a.kind === 'audio') {
    return (
      <div className="voice">
        <audio controls src={`data:audio/${a.format === 'mp3' ? 'mpeg' : 'wav'};base64,${a.data}`} />
        {a.peaks && (
          <div className="bars" aria-hidden>
            {a.peaks.map((p, i) => <i key={i} style={{ height: `${Math.max(8, p * 100)}%` }} />)}
          </div>
        )}
        {a.transcript && <div className="help">{a.transcript}</div>}
      </div>
    );
  }
  return (
    <span className="chip">
      <FileText size={14} /> {a.name}
    </span>
  );
}

interface Turn {
  user: Message | null;
  replies: Message[];
}

function Media({ apiKey, path, folder }: { apiKey: string; path: string; folder?: string }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let made = '';
    let gone = false;
    mediaBlob(apiKey, path, folder).then(
      (blob) => !gone && setUrl((made = URL.createObjectURL(blob))),
      (e: Error) => !gone && setError(e.message),
    );
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [apiKey, path, folder]);
  const name = path.split('/').pop();
  const size = { maxWidth: '100%', maxHeight: 420, borderRadius: 8, display: 'block' } as const;
  if (error || !url) return <p>{name}: {error || 'loading'}</p>;
  return (
    <figure style={{ margin: '8px 0' }}>
      {/\.(mp4|webm)$/i.test(path) ? <video src={url} controls style={size} /> : /\.(mp3|wav|ogg)$/i.test(path) ? <audio src={url} controls /> : <img src={url} alt={name} style={size} />}
      <figcaption><a href={url} download={name}>{name}</a></figcaption>
    </figure>
  );
}

export function toTurns(messages: Message[]): Turn[] {
  const turns: Turn[] = [];
  for (const m of messages) {
    if (m.role === 'user') turns.push({ user: m, replies: [] });
    else if (turns.length) turns.at(-1)!.replies.push(m);
    else turns.push({ user: null, replies: [m] });
  }
  return turns;
}

function Branches({ chat, message }: { chat: Chat; message: Message }) {
  const siblings = siblingsOf(chat.messages, message);
  const at = siblings.findIndex((s) => s.id === message.id);
  if (siblings.length < 2 || at < 0) return null;
  return (
    <span className="branches">
      <button aria-label="Previous version" disabled={at === 0 || chat.generating} onClick={() => void chat.showBranch(siblings[at - 1]!.id)}>
        <ChevronLeft size={14} />
      </button>
      {at + 1}/{siblings.length}
      <button aria-label="Next version" disabled={at === siblings.length - 1 || chat.generating} onClick={() => void chat.showBranch(siblings[at + 1]!.id)}>
        <ChevronRight size={14} />
      </button>
    </span>
  );
}

function UserMessage({ chat, message }: { chat: Chat; message: Message }) {
  const [draft, setDraft] = useState<string | null>(null);
  const submit = () => {
    if (draft === null || (!draft.trim() && !message.attachments)) return;
    setDraft(null);
    void chat.edit(message, draft);
  };
  return (
    <div className="user">
      {message.attachments && <div className="attachments">{message.attachments.map((a) => <AttachmentView key={a.id} a={a} />)}</div>}
      {draft === null ? (
        message.content && <div className="bubble">{message.content}</div>
      ) : (
        <div className="editor">
          <textarea
            autoFocus aria-label="Edit message" rows={3} value={draft} onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setDraft(null);
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit();
            }}
          />
          <div>
            <button className="button" onClick={() => setDraft(null)}>Cancel</button>
            <button className="button primary" disabled={chat.generating} onClick={submit}>Send</button>
          </div>
        </div>
      )}
      <div className="actions">
        <Branches chat={chat} message={message} />
        <button aria-label="Copy message" title="Copy" onClick={() => void copyText(message.content)}><Copy size={15} /></button>
        <button aria-label="Edit" title="Edit" disabled={chat.generating} onClick={() => setDraft(message.content)}><Pencil size={15} /></button>
      </div>
    </div>
  );
}

function Stats({ replies }: { replies: Message[] }) {
  const timed = replies.filter((r) => r.timings);
  const last = timed.at(-1)?.timings;
  if (!last) return null;
  const made = timed.reduce((s, r) => s + (r.timings!.predicted_n ?? 0), 0);
  return (
    <span className="stats">
      {(last.prompt_n ?? 0) + (last.cache_n ?? 0)} prompt · {made} tokens
      {last.predicted_per_second ? ` · ${last.predicted_per_second.toFixed(1)} t/s` : ''}
    </span>
  );
}

function Reply(props: { apiKey: string; chat: Chat; replies: Message[]; streaming: boolean; since: number; showWork: boolean; showStats: boolean }) {
  const { chat, replies, streaming, showWork } = props;
  const answers = replies.filter((r) => r.role === 'assistant');
  if (!answers.length && !streaming) return null;
  const segments = segmentsOf(replies);
  const live = streaming ? { label: liveLabel(replies), since: props.since } : undefined;
  // The status line is the last run of work; if text came after it, a new line goes underneath.
  const tail = segments.filter((x) => x.kind !== 'note').at(-1);
  const liveId = live && tail?.kind === 'steps' ? tail.id : null;

  return (
    <div className="reply">
      {segments.map((x) =>
        x.kind === 'text' ? (
          <Markdown key={x.id} text={x.text} />
        ) : x.kind === 'note' ? (
          <div key={x.id} className="note">{x.text}</div>
        ) : (
          <Activity key={x.id} steps={x.steps} showWork={showWork} live={x.id === liveId ? live : undefined} />
        ),
      )}
      {live && !liveId && <Activity steps={[]} showWork={showWork} live={live} />}
      {replies.flatMap((r) => r.media ?? []).map((m, i) => <Media key={m.path + i} apiKey={props.apiKey} {...m} />)}
      {!streaming && (
        <div className="actions">
          <Branches chat={chat} message={answers[0]!} />
          <button aria-label="Copy reply" title="Copy" onClick={() => void copyText(answers.map((a) => a.content).filter(Boolean).join('\n\n'))}>
            <Copy size={15} />
          </button>
          <button aria-label="Regenerate" title="Regenerate" disabled={chat.generating} onClick={() => void chat.regenerate(answers[0]!.id)}>
            <RefreshCw size={15} />
          </button>
          {props.showStats && <Stats replies={answers} />}
        </div>
      )}
    </div>
  );
}

export function Messages({ apiKey, chat, showWork, showStats }: { apiKey: string; chat: Chat; showWork: boolean; showStats: boolean }) {
  const turns = toTurns(chat.visible);
  return (
    <>
      {turns.map((t, i) => (
        <div key={t.user?.id ?? i} className="turn">
          {t.user && <UserMessage chat={chat} message={t.user} />}
          <Reply apiKey={apiKey}
            chat={chat}
            replies={t.replies}
            streaming={chat.generatingHere && i === turns.length - 1}
            since={chat.startedAt}
            showWork={showWork}
            showStats={showStats}
          />
        </div>
      ))}
    </>
  );
}
