import { Brain, ChevronDown, ChevronLeft, ChevronRight, Copy, FileText, Pencil, RefreshCw, Wrench } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { siblingsOf } from '../lib/tree';
import type { Attachment, Message } from '../lib/types';
import type { Chat } from '../lib/useChat';
import { copyText } from './common';
import { Markdown } from './Markdown';

/** Follows "show work in progress" until the user opens or closes it by hand. */
function Fold(props: { icon: ReactNode; title: string; auto: boolean; children: ReactNode }) {
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = choice ?? props.auto;
  return (
    <div className="fold">
      <button aria-expanded={open} onClick={() => setChoice(!open)}>
        {props.icon}
        <span>{props.title}</span>
        <ChevronDown size={14} className={open ? 'flip' : ''} />
      </button>
      {open && <div className="fold-body">{props.children}</div>}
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

function Reply(props: { chat: Chat; replies: Message[]; streaming: boolean; showWork: boolean; showStats: boolean }) {
  const { chat, replies, streaming, showWork } = props;
  const answers = replies.filter((r) => r.role === 'assistant');
  const results = new Map(replies.filter((r) => r.role === 'tool').map((r) => [r.toolCallId, r.content]));
  if (!answers.length) return null;
  const working = streaming && showWork;
  const empty = !answers.some((a) => a.content || a.reasoning || a.toolCalls);

  return (
    <div className="reply">
      {answers.map((m) => (
        <div key={m.id}>
          {m.reasoning && (
            <Fold icon={<Brain size={14} />} title={streaming && !m.content ? 'Thinking...' : 'Thought process'} auto={working}>
              <Markdown text={m.reasoning} />
            </Fold>
          )}
          {m.content && <Markdown text={m.content} />}
          {m.toolCalls?.map((call) => (
            <Fold key={call.id} icon={<Wrench size={14} />} title={`${results.has(call.id) ? 'Used' : 'Calling'} ${call.function.name}`} auto={working}>
              <pre>{call.function.arguments || '{}'}</pre>
              {results.has(call.id) && <pre>{results.get(call.id)}</pre>}
            </Fold>
          ))}
          {m.note && <div className="note">{m.note}</div>}
        </div>
      ))}
      {streaming && empty && <div className="dots" aria-label="Generating"><i /><i /><i /></div>}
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

export function Messages({ chat, showWork, showStats }: { chat: Chat; showWork: boolean; showStats: boolean }) {
  const turns = toTurns(chat.visible);
  return (
    <>
      {turns.map((t, i) => (
        <div key={t.user?.id ?? i} className="turn">
          {t.user && <UserMessage chat={chat} message={t.user} />}
          <Reply chat={chat} replies={t.replies} streaming={chat.generatingHere && i === turns.length - 1} showWork={showWork} showStats={showStats} />
        </div>
      ))}
    </>
  );
}
