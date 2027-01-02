import { ArrowUp, Check, Mic, Plus, Square, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MAX_SECONDS, record, toWav, type Recording } from '../lib/audio';
import { transcribeAudio } from '../lib/api';
import { uid } from '../lib/db';
import { readFile } from '../lib/files';
import { friendlyExternal, modelName } from '../lib/models';
import { THINKING } from '../lib/request';
import type { Attachment, Capabilities, ModelEntry, Settings, ThinkingLevel } from '../lib/types';
import { useDismiss } from './common';
import { AttachmentView } from './Messages';

interface Props {
  settings: Settings;
  caps: Capabilities | null;
  /** For voice typing's own call to the server; separate from whichever model is loaded. */
  apiKey: string;
  /** A speech-to-text engine is set up and reachable. */
  voice: boolean;
  ready: boolean;
  generating: boolean;
  /** Admins see the models on the server; everyone else only ever sees Wolfras AI. */
  models: ModelEntry[];
  externalModels: string[];
  /** Set when the agent tools are available. */
  onMode?: (mode: Settings['permissionMode']) => void;
  onPickModel: (id: string) => void;
  /** The offline model is switched off. */
  localOff?: boolean;
  /** Set for the admin: opens the form for an outside API. */
  onAddApi?: () => void;
  onThinking: (level: ThinkingLevel) => void;
  onSend: (text: string, attachments: Attachment[]) => Promise<boolean>;
  onStop: () => void;
  /** Holds a message until the reply being written is finished. */
  onQueue: (text: string, attachments: Attachment[]) => void;
}

function Meter({ recording, onDone, onCancel }: { recording: Recording; onDone: () => void; onCancel: () => void }) {
  const [bars, setBars] = useState<number[]>(() => Array(48).fill(0));
  const [seconds, setSeconds] = useState(0);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => {
      setBars((b) => [...b.slice(1), recording.level()]);
      const s = Math.floor((Date.now() - started) / 1000);
      setSeconds(s);
      if (s >= MAX_SECONDS) done.current();
    }, 80);
    return () => clearInterval(timer);
  }, [recording]);
  return (
    <div className="recording">
      <button className="round" aria-label="Cancel recording" onClick={onCancel}><X size={18} /></button>
      <div className="bars live" aria-hidden>
        {bars.map((v, i) => <i key={i} style={{ height: `${Math.max(6, v * 100)}%` }} />)}
      </div>
      <span>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>
      <button className="round send" aria-label="Finish recording" onClick={onDone}><Check size={18} /></button>
    </div>
  );
}

export function Composer(props: Props) {
  const { settings, caps } = props;
  const [text, setText] = useState('');
  const [files, setFiles] = useState<Attachment[]>([]);
  const [problem, setProblem] = useState('');
  const [reading, setReading] = useState(false);
  const [recording, setRecording] = useState<Recording | null>(null);
  // Same recorder either way; this says what to do with it once it stops.
  const dictating = useRef(false);
  /** Words heard so far, shown in the box while the owner is still speaking. */
  const [heard, setHeard] = useState('');
  const [finishing, setFinishing] = useState(false);
  const [menu, setMenu] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const sending = useRef(false);
  useDismiss(menu, () => setMenu(false));

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text, recording]);

  const add = async (list: File[]) => {
    setProblem('');
    setReading(true);
    for (const file of list) {
      try {
        const attachment = await readFile(file, settings, caps);
        setFiles((f) => [...f, attachment]);
      } catch (e) {
        setProblem((e as Error).message);
      }
    }
    setReading(false);
  };

  // "Add to chat" in the Files panel.
  useEffect(() => {
    const mention = (e: Event) => setText((t) => `${t}${t && !t.endsWith(' ') ? ' ' : ''}@${(e as CustomEvent<string>).detail} `);
    // A starter prompt fills the box; the person still decides whether to send it.
    const starter = (e: Event) => {
      setText((e as CustomEvent<string>).detail);
      area.current?.focus();
    };
    window.addEventListener('wolfras-mention', mention);
    window.addEventListener('wolfras-prompt', starter);
    return () => {
      window.removeEventListener('wolfras-mention', mention);
      window.removeEventListener('wolfras-prompt', starter);
    };
  }, []);

  const canSend = props.ready && !reading && !finishing && !(recording && dictating.current) && (!!text.trim() || files.length > 0);

  const submit = async (value = text, attached = files) => {
    if (sending.current) return;
    sending.current = true;
    if (await props.onSend(value.trim(), attached)) {
      setText('');
      setFiles([]);
    } else setFiles(attached);
    sending.current = false;
  };

  const canDictate = settings.voiceTyping && props.voice;

  const join = (before: string, said: string) => (said && before && !/\s$/.test(before) ? `${before} ${said}` : before + said);
  const listen = async (audio: Blob) => {
    const wav = await toWav(audio, settings.boostQuiet);
    const bytes = Uint8Array.from(atob(wav.data), (c) => c.charCodeAt(0));
    const said = await transcribeAudio(props.apiKey, bytes);
    // The engine marks silence and noises in square brackets, and breaks lines between phrases.
    return said.replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
  };

  // Live words: send what is recorded so far, one request at a time.
  useEffect(() => {
    if (!recording || !dictating.current) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const started = Date.now();
    const next = async () => {
      try {
        const audio = recording.snapshot();
        if (audio.size) {
          const said = await listen(audio);
          if (live && said) setHeard(said);
        }
      } catch {
        // A partial recording that cannot be read is skipped. The final one reports errors.
      }
      // Long recordings get too slow to repeat; the full text still arrives at the end.
      if (live && Date.now() - started < 60_000) timer = setTimeout(next, 700);
    };
    timer = setTimeout(next, 900);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [recording]);

  const startRecording = async (dictate: boolean) => {
    setHeard('');
    setProblem('');
    dictating.current = dictate;
    try {
      setRecording(await record(settings));
    } catch (e) {
      setProblem((e as Error).name === 'NotAllowedError' ? 'Microphone permission was denied' : (e as Error).message);
    }
  };

  const finishRecording = async () => {
    const current = recording;
    if (!current) return;
    setRecording(null);
    if (dictating.current) {
      setFinishing(true);
      try {
        const said = await listen(await current.stop());
        setText((t) => join(t, said));
        area.current?.focus();
      } catch (e) {
        setProblem((e as Error).message);
      }
      setHeard('');
      setFinishing(false);
      return;
    }
    setReading(true);
    try {
      const wav = await toWav(await current.stop(), settings.boostQuiet);
      {
        setFiles((f) => [...f, { id: uid(), kind: 'audio', name: 'Voice message', format: 'wav', ...wav }]);
      }
    } catch (e) {
      setProblem((e as Error).message);
    }
    setReading(false);
  };

  const level = THINKING.find((t) => t.id === settings.thinking)!;

  return (
    <div
      className="composer"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        void add([...e.dataTransfer.files]);
      }}
    >
      {problem && <div className="note" role="alert">{problem}</div>}
      {(files.length > 0 || reading) && (
        <div className="attachments">
          {files.map((a) => (
            <div key={a.id} className="attachment">
              <AttachmentView a={a} />
              <button aria-label={`Remove ${a.name}`} onClick={() => setFiles((f) => f.filter((x) => x.id !== a.id))}><X size={12} /></button>
            </div>
          ))}
          {reading && <span className="help">Reading...</span>}
        </div>
      )}
      <div className="input-bar">
        {recording && !dictating.current ? (
          <Meter
            recording={recording}
            onDone={() => void finishRecording()}
            onCancel={() => {
              recording.cancel();
              setRecording(null);
            }}
          />
        ) : (
          <>
            <input
              ref={picker} type="file" multiple hidden data-testid="file-input"
              accept={`${caps?.vision ? 'image/*,' : ''}${caps?.audio ? 'audio/*,' : ''}application/pdf,text/*,.md,.json,.jsonl,.csv,.ts,.tsx,.js,.py,.java,.c,.cpp,.h,.rs,.go,.php,.sh,.sql,.yaml,.yml,.toml,.xml,.log`}
              onChange={(e) => {
                void add([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
            <button className="round" aria-label="Add files" title="Add files" onClick={() => picker.current?.click()}><Plus size={20} /></button>
            <button
              className="round" aria-label={canDictate ? 'Speak your message' : 'Record voice message'} disabled={(!canDictate && !caps?.audio) || !props.ready}
              title={canDictate ? 'Speak your message' : caps?.audio ? 'Record voice message' : 'This model has no audio input, and no speech-to-text engine is set up'}
              onClick={() => void startRecording(canDictate)}
            >
              <Mic size={18} />
            </button>
            <textarea
              ref={area} rows={1} value={join(text, heard)} readOnly={!!recording || finishing}
              placeholder={recording ? 'Listening…' : 'Type a message...'} aria-label="Message"
              onChange={(e) => setText(e.target.value)}
              onPaste={(e) => {
                if (e.clipboardData.files.length) {
                  e.preventDefault();
                  void add([...e.clipboardData.files]);
                }
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                const modifier = e.ctrlKey || e.metaKey;
                if (e.altKey && props.generating) {
                  e.preventDefault();
                  if (canSend) (props.onQueue(text.trim(), files), setText(''), setFiles([]));
                  return;
                }
                if (settings.sendOnEnter ? !e.shiftKey : modifier) {
                  e.preventDefault();
                  if (canSend) void submit();
                }
              }}
            />
            {finishing && <span className="help" role="status">Writing it down…</span>}
            {recording && (
              <div className="dictation">
                <Meter
                  recording={recording}
                  onDone={() => void finishRecording()}
                  onCancel={() => {
                    recording.cancel();
                    setRecording(null);
                    setHeard('');
                  }}
                />
              </div>
            )}
            {props.onMode && (
              <select
                className={`model-picker ${settings.permissionMode === 'bypass' ? 'bypass' : ''}`} aria-label="Permission mode" title={settings.permissionMode === 'bypass' ? 'Commands run without asking you' : 'What the AI may do without asking'}
                value={settings.permissionMode}
                onChange={(e) => props.onMode!(e.target.value as Settings['permissionMode'])}
              >
                <option value="ask">Ask first</option>
                <option value="edits">Auto-edit files</option>
                <option value="auto">Auto in sandbox</option>
                <option value="plan">Plan only</option>
                <option value="bypass">Bypass permissions</option>
              </select>
            )}
            {(props.models.length > 0 || props.externalModels.length > 0 || props.onAddApi) && (
              <select
                className="model-picker" aria-label="Model"
                value={props.externalModels.includes(settings.externalModel) ? settings.externalModel : props.localOff ? '' : (props.models.find((m) => m.active)?.id ?? '')}
                onChange={(e) => (e.target.value === '+api' ? props.onAddApi?.() : props.onPickModel(e.target.value))}
              >
                {props.localOff ? <option value="" disabled>Offline model is off</option> : !props.models.length && <option value="">Wolfras AI (local)</option>}
                {props.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {modelName(m.id, settings.modelNames)}
                    {props.localOff ? ' (turn on)' : ''}
                    {settings.showCapabilities ? `${m.vision ? ' 👁' : ''}${m.audio ? ' 🎤' : ''}${m.active && caps?.reasoning ? ' 🧠' : ''}${m.active && caps?.tools ? ' 🔧' : ''}` : ''}
                  </option>
                ))}
                {props.externalModels.length > 0 && (
                  <optgroup label="External">
                    {props.externalModels.map((id) => <option key={id} value={id} title={id.replace('::', ': ')}>{friendlyExternal(id)}</option>)}
                  </optgroup>
                )}
                {props.onAddApi && <option value="+api">+ Add API key…</option>}
              </select>
            )}
            <div className="popover-anchor">
              <button
                className="thinking" aria-haspopup="menu" aria-expanded={menu} disabled={!caps?.reasoning}
                title={caps?.reasoning ? 'Thinking level' : 'This model does not support thinking'}
                onClick={() => setMenu(!menu)}
              >
                Thinking: {level.label}
              </button>
              {menu && (
                <div className="menu up" role="menu">
                  {THINKING.map((t) => (
                    <button key={t.id} role="menuitemradio" aria-checked={t.id === level.id} onClick={() => { props.onThinking(t.id); setMenu(false); }}>
                      <span>{t.label}<small>{t.hint}</small></span>
                      {t.id === level.id && <Check size={14} />}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {props.generating && canSend && (
              <button
                className="button small queue-button" title="Send after this reply is finished (Alt+Enter)"
                onClick={() => (props.onQueue(text.trim(), files), setText(''), setFiles([]))}
              >
                Queue
              </button>
            )}
            {props.generating && (
              <button className="round stop" aria-label="Stop" title="Stop this reply" onClick={props.onStop}><Square size={14} fill="currentColor" /></button>
            )}
            {(!props.generating || canSend) && (
              <button
                className={`round send ${canSend ? 'active' : ''}`} aria-label={props.generating ? 'Send now' : 'Send'} title={props.generating ? 'Send now: the AI reads it at its next step, without stopping' : 'Send'}
                disabled={!canSend} onClick={() => void submit()}
              >
                <ArrowUp size={18} />
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
