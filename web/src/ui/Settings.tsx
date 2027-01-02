import { ACCENTS, isHex } from '../lib/accent';
import { Bot, Code, Database, MessageSquare, Mic, Minus, Monitor, Moon, Package, Paperclip, Plus, Search, SlidersHorizontal, Smartphone, Sun, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { customJsonError } from '../lib/settings';
import type { Capabilities, Settings } from '../lib/types';
import { Row, Toggle } from './common';
import { ClaudeTab } from './ClaudeTab';
import { DataTab } from './DataTab';
import { McpTab } from './McpTab';
import { ModelsTab } from './ModelsTab';
import { RemoteTab } from './RemoteTab';

export interface SettingsProps {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
  caps: Capabilities | null;
  /** A real speech-to-text engine is set up and reachable, for voice typing. */
  voice: boolean;
  admin: boolean;
  onDataChanged: () => Promise<void>;
  onModelsChanged: () => void;
  onClose: () => void;
  start?: Tab;
  localOn: boolean;
  onLocal: (on: boolean) => void;
}

export type Tab = 'General' | 'Chat' | 'Models' | 'MCP' | 'Claude' | 'Remote' | 'Voice' | 'Data' | 'Developer';

const TABS: { id: Tab; icon: ReactNode; keywords: string }[] = [
  { id: 'General', icon: <SlidersHorizontal size={15} />, keywords: 'accent colour color theme light dark system send message on enter show statistics speed token api key system message interface size zoom enlarge text bigger smaller' },
  { id: 'Chat', icon: <MessageSquare size={15} />, keywords: 'conversation tabs attachments parse pdf as image dpi show work in progress disable automatic scroll title llm' },
  { id: 'Models', icon: <Package size={15} />, keywords: 'offline local model turn on off memory ram external api key provider openai anthropic gemini openrouter search hugging face models names short detailed raw group by family modalities capabilities download manager' },
  { id: 'MCP', icon: <Paperclip size={15} />, keywords: 'agent web search internet browser files code mcp server url add tools browser javascript current time search chats' },
  { id: 'Voice', icon: <Mic size={15} />, keywords: 'transcription transcribe voice messages boost quiet speech noise suppression echo cancellation automatic gain microphone voice typing dictation dictate speech to text whisper' },
  { id: 'Data', icon: <Database size={15} />, keywords: 'import export delete all backup conversations settings zip jsonl' },
  { id: 'Claude', icon: <Bot size={15} />, keywords: 'claude connector claude.ai remote files folders commands cloud server approve' },
  { id: 'Remote', icon: <Smartphone size={15} />, keywords: 'phone mobile remote control app sign out connector server' },
  { id: 'Developer', icon: <Code size={15} />, keywords: 'pre-fill kv cache custom json parameters css reload app' },
];

function AccentColor({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const shown = typed ?? value;
  const valid = isHex(shown);
  return (
    <Row title="Accent Color" help={valid ? 'Changes at once. Stop buttons and errors stay red.' : 'Type # and six digits or letters a-f, like #c6613f.'}>
      <div className="swatches" role="radiogroup" aria-label="Accent Color">
        {ACCENTS.map((a) => (
          <button key={a.color} type="button" className="swatch" role="radio" aria-checked={value === a.color} aria-label={a.name} title={a.name} style={{ background: a.color }} onClick={() => (setTyped(null), onChange(a.color))} />
        ))}
        <span className="swatch" data-testid="accent-preview" style={{ background: valid ? shown : 'transparent', borderColor: 'var(--line)' }} />
        <input
          className="hex" aria-label="Custom accent colour" aria-invalid={!valid} spellCheck={false} maxLength={7} value={shown}
          onChange={(e) => {
            setTyped(e.target.value);
            if (isHex(e.target.value)) onChange(e.target.value.toLowerCase());
          }}
          onBlur={() => setTyped(null)}
        />
      </div>
    </Row>
  );
}

const clampScale = (v: number) => Math.min(1.6, Math.max(0.8, Math.round(v * 10) / 10));

function General({ settings: s, update }: SettingsProps) {
  return (
    <>
      <Row title="Theme">
        <div className="segmented" role="radiogroup" aria-label="Theme">
          {([['system', Monitor], ['light', Sun], ['dark', Moon]] as const).map(([id, Icon]) => (
            <button key={id} role="radio" aria-checked={s.theme === id} aria-label={id} title={id} onClick={() => update({ theme: id })}>
              <Icon size={15} />
            </button>
          ))}
        </div>
      </Row>
      <AccentColor value={s.accent} onChange={(accent) => update({ accent })} />
      <Row title="Interface size" help="Enlarges everything: text, buttons and panels.">
        <div className="segmented" role="group" aria-label="Interface size">
          <button aria-label="Smaller" title="Smaller" disabled={s.uiScale <= 0.8} onClick={() => update({ uiScale: clampScale(s.uiScale - 0.1) })}><Minus size={14} /></button>
          <button aria-label="Reset to 100%" title="Reset" onClick={() => update({ uiScale: 1 })}>{Math.round(s.uiScale * 100)}%</button>
          <button aria-label="Larger" title="Larger" disabled={s.uiScale >= 1.6} onClick={() => update({ uiScale: clampScale(s.uiScale + 0.1) })}><Plus size={14} /></button>
        </div>
      </Row>
      <Row title="Send message on Enter" help="When off, Enter adds a new line and Ctrl/Cmd + Enter sends.">
        <Toggle label="Send message on Enter" checked={s.sendOnEnter} onChange={(v) => update({ sendOnEnter: v })} />
      </Row>
      <Row title="Show statistics" help="Speed and token counts under each reply.">
        <Toggle label="Show statistics" checked={s.showStats} onChange={(v) => update({ showStats: v })} />
      </Row>
      <label className="field">
        <span className="row-title">API Key</span>
        <input type="password" autoComplete="off" value={s.apiKey} onChange={(e) => update({ apiKey: e.target.value })} />
        <span className="help">Saved as you type. The flash disk launcher fills it in for you; elsewhere, create one with <code>npm run keys -- create yourname</code>.</span>
      </label>
      <label className="field">
        <span className="row-title">System message</span>
        <span className="help">Tells the model how to respond. It is added after the Wolfras AI instructions.</span>
        <textarea rows={9} value={s.systemMessage} placeholder="You are a helpful assistant. Answer briefly and ask when something is unclear." onChange={(e) => update({ systemMessage: e.target.value })} />
      </label>
    </>
  );
}

function ChatTab({ settings: s, update }: SettingsProps) {
  const [dpi, setDpi] = useState(String(s.pdfDpi));
  return (
    <>
      <h3>Conversations</h3>
      <Row title="Conversation tabs" help="Show open chats as tabs above the conversation.">
        <Toggle label="Conversation tabs" checked={s.conversationTabs} onChange={(v) => update({ conversationTabs: v })} />
      </Row>
      <h3>Attachments</h3>
      <Row title="Parse PDF as image" help="Parse PDF as image instead of text. Automatically falls back to text processing for non-vision models. Applies to files added from now on.">
        <Toggle label="Parse PDF as image" checked={s.pdfAsImage} onChange={(v) => update({ pdfAsImage: v })} />
      </Row>
      <label className="field">
        <span className="row-title">PDF image DPI</span>
        <input
          type="number" min={36} max={300} value={dpi} onChange={(e) => setDpi(e.target.value)}
          onBlur={() => {
            const next = Math.min(300, Math.max(36, Math.round(Number(dpi)) || 108));
            setDpi(String(next));
            update({ pdfDpi: next });
          }}
        />
        <span className="help">Pixels per inch each PDF page renders as when it is parsed as images. 108 is the default; 216 is a good fit for dense tables.</span>
      </label>
      <h3>While generating</h3>
      <Row title="Show work in progress" help="Expand the thought process and the tool calls of a reply while it generates, and fold them again once it is done. Sections you expand or collapse by hand keep your choice.">
        <Toggle label="Show work in progress" checked={s.showWork} onChange={(v) => update({ showWork: v })} />
      </Row>
      <Row title="Disable automatic scroll" help="Stop the view from following new content while messages stream.">
        <Toggle label="Disable automatic scroll" checked={s.disableAutoScroll} onChange={(v) => update({ disableAutoScroll: v })} />
      </Row>
      <h3>Titles</h3>
      <fieldset>
        <legend className="row-title">Conversation title</legend>
        {([['firstLine', 'Use first non-empty line for the conversation title'], ['llm', 'Generate title with LLM']] as const).map(([id, label]) => (
          <label key={id} className="radio">
            <input type="radio" name="title" checked={s.titleMode === id} onChange={() => update({ titleMode: id })} /> {label}
          </label>
        ))}
        <p className="help">The first line is instant. The LLM option asks the model for a title after the first reply, which takes extra time on a CPU.</p>
      </fieldset>
    </>
  );
}

/** Which speech-to-text model the desktop app runs. */
function VoiceModel() {
  const [list, setList] = useState<{ names: string[]; current: string } | null>(null);
  const [note, setNote] = useState('');
  useEffect(() => {
    void window.wolfrasDesktop?.voiceModels().then(setList);
  }, []);
  if (!list) return null;
  const label = (file: string) => file.split(/[\\/]/).pop()!.replace(/^ggml-|\.bin$/gi, '');
  return (
    <label className="voice-model">
      Transcription model
      <select
        value={list.current}
        onChange={(e) => {
          const current = e.target.value;
          setNote('Restarting the speech engine…');
          void window.wolfrasDesktop!.setVoiceModel(current).then((done) => {
            if (done) setList({ ...list, current });
            setNote(done ? 'Changed. Give it a few seconds before you speak.' : 'That model could not be used.');
          });
        }}
      >
        {list.names.map((n) => <option key={n} value={n}>{label(n)}</option>)}
      </select>
      <span className="help" role="status">{note || 'Smaller models are faster and make more mistakes.'}</span>
    </label>
  );
}

function VoiceTab({ settings: s, update, caps, voice }: SettingsProps) {
  const toggles = [
    ['voiceTyping', 'Voice typing', 'Click the mic to speak; what you say is written into the message box for you to check before sending.', !voice],
    ['transcribe', 'Transcribe voice messages', 'Write down what was said in each voice message, to read under its waveform. The chat model writes it.', !caps?.audio],
    ['boostQuiet', 'Boost quiet speech', 'Raise quiet speech, up to eight times louder. Only speech is measured, and loud speech is left as it is.', false],
    ['noiseSuppression', 'Noise suppression', 'Let the browser filter background noise out of what the microphone records. Some browsers ignore this.', false],
    ['echoCancellation', 'Echo cancellation', 'Let the browser remove what your speakers play from the recording. Some browsers ignore this.', false],
    ['autoGain', 'Automatic gain', 'Let the browser even out how loud you sound. Some browsers ignore this.', false],
  ] as const;
  return (
    <>
      <VoiceModel />
      <div className="row-title">Voice typing</div>
      <p className="help">
        Needs a speech-to-text engine on this computer (a whisper.cpp build, same as the local model).
        {!voice && <strong> None is set up right now, so voice typing is unavailable.</strong>}
      </p>
      <div className="row-title">Transcription model</div>
      <p className="help">
        This server runs one model, which transcribes your voice when it has audio input.
        {!caps?.audio && <strong> The current model has no audio input, so voice messages and transcription are unavailable.</strong>}
      </p>
      {toggles.map(([key, title, help, disabled]) => (
        <Row key={key} title={title} help={help}>
          <Toggle label={title} checked={s[key] && !disabled} disabled={disabled} onChange={(v) => update({ [key]: v })} />
        </Row>
      ))}
    </>
  );
}

function Developer({ settings: s, update }: SettingsProps) {
  const [json, setJson] = useState(s.customJson);
  const error = customJsonError(json);
  return (
    <>
      <Row title="Pre-fill KV cache after each response" help="Processes the conversation again right after a reply, so the next answer starts sooner. Uses the CPU while you type.">
        <Toggle label="Pre-fill KV cache after each response" checked={s.prefillCache} onChange={(v) => update({ prefillCache: v })} />
      </Row>
      <label className="field">
        <span className="row-title">Custom JSON parameters</span>
        <textarea
          rows={6} spellCheck={false} value={json} placeholder={'{"temperature": 0.7, "top_k": 40}'} aria-invalid={!!error}
          onChange={(e) => {
            setJson(e.target.value);
            if (!customJsonError(e.target.value)) update({ customJson: e.target.value });
          }}
        />
        {error && <span className="note">Not saved: {error}</span>}
        <span className="help">Sampling parameters such as temperature, top_p, top_k, min_p, repeat_penalty, seed, stop and max_tokens. The server ignores anything it does not allow.</span>
      </label>
      <label className="field">
        <span className="row-title">Custom CSS</span>
        <textarea rows={6} spellCheck={false} value={s.customCss} placeholder=".bubble { border-radius: 4px; }" onChange={(e) => update({ customCss: e.target.value })} />
        <span className="help">If your CSS hides the interface, open the app with <code>?nocss</code> at the end of the address.</span>
      </label>
      <button className="button" onClick={() => location.reload()}>Reload app</button>
    </>
  );
}

const PANELS: Record<Tab, (p: SettingsProps) => ReactNode> = {
  General: (p) => <General {...p} />,
  Chat: (p) => <ChatTab {...p} />,
  Models: (p) => <ModelsTab {...p} />,
  MCP: (p) => <McpTab {...p} />,
  Claude: (p) => <ClaudeTab {...p} />,
  Remote: (p) => <RemoteTab {...p} />,
  Voice: (p) => <VoiceTab {...p} />,
  Data: (p) => <DataTab {...p} />,
  Developer: (p) => <Developer {...p} />,
};

export function SettingsModal(props: SettingsProps) {
  const [tab, setTab] = useState<Tab>(props.start ?? 'General');
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const shown = TABS.filter((t) => !needle || `${t.id} ${t.keywords}`.toLowerCase().includes(needle));
  const active = shown.some((t) => t.id === tab) ? tab : shown[0]?.id;
  const { onClose } = props;

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [onClose]);

  return (
    <div className="backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Settings">
        <header>
          <h2>Settings</h2>
          <button className="round" aria-label="Close settings" onClick={onClose}><X size={18} /></button>
        </header>
        <nav>
          <label className="settings-search">
            <Search size={15} />
            <input placeholder="Search settings" aria-label="Search settings" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          {shown.map((t) => (
            <button key={t.id} aria-current={t.id === active} onClick={() => setTab(t.id)}>{t.icon} {t.id}</button>
          ))}
          {!shown.length && <p className="help">No settings found</p>}
        </nav>
        <section>{active && PANELS[active](props)}</section>
      </div>
    </div>
  );
}
