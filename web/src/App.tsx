import { AlertTriangle, ArrowDown, KeyRound, Menu, RefreshCw, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as api from './lib/api';
import { storeSettings } from './lib/db';
import type { Attachment, ModelEntry, ServerInfo, Settings } from './lib/types';
import { useChat } from './lib/useChat';
import { Composer } from './ui/Composer';
import { Messages } from './ui/Messages';
import { SettingsModal } from './ui/Settings';
import { Sidebar } from './ui/Sidebar';

type Status = 'checking' | 'ok' | 'loading' | 'down' | 'unauthorized';

const OUTSIDE_CAPS = { vision: true, audio: false, reasoning: false, tools: true, contextSize: null };

export function App({ initial }: { initial: Settings }) {
  const [settings, setSettings] = useState(initial);
  const [status, setStatus] = useState<Status>('checking');
  const [statusText, setStatusText] = useState('');
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [models, setModels] = useState<ModelEntry[]>([]);
  const [showSettings, setShowSettings] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [tabs, setTabs] = useState<string[]>([]);
  const [atBottom, setAtBottom] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const key = settings.apiKey;
  const external = useRef(settings.externalModel);
  external.current = settings.externalModel;

  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((s) => {
      const next = { ...s, ...patch };
      void storeSettings(next);
      return next;
    });
  }, []);

  const connect = useCallback(async () => {
    try {
      const up = await api.health();
      const next = await api.serverInfo(key).catch((e: unknown) => {
        throw up ? e : new api.ApiError('', 0);
      });
      setInfo(next);
      // Without the local model, only an outside model can answer.
      const outside = next.externalModels.includes(external.current);
      setStatus(next.loading && !outside ? 'loading' : up || outside ? 'ok' : 'down');
      if (!up && !outside) setStatusText('The local model is not running. Start it, or pick an outside model.');
      // The model list needs llama-server.
      setModels(next.admin && up ? (await api.listModels(key)).models : []);
    } catch (e) {
      const unauthorized = e instanceof api.ApiError && (e.status === 401 || e.status === 429);
      setStatus(unauthorized ? 'unauthorized' : 'down');
      setStatusText(unauthorized ? (e as Error).message : 'Server is not running or unreachable');
      if (unauthorized) setInfo(null);
    }
  }, [key]);

  useEffect(() => {
    // Wait for typing to stop before testing a new key.
    const first = setTimeout(() => void connect(), 400);
    const poll = setInterval(async () => {
      const up = (await api.health()) || !!external.current;
      setStatus((s) => {
        if (!up) return 'down';
        if (s === 'down') void connect();
        return s;
      });
      if (!up) setStatusText('Server is not running or unreachable');
    }, 10_000);
    return () => {
      clearTimeout(first);
      clearInterval(poll);
    };
  }, [connect]);

  const picked = useRef(settings.externalModel);
  useEffect(() => {
    if (picked.current === settings.externalModel) return;
    picked.current = settings.externalModel;
    void connect();
  }, [settings.externalModel, connect]);

  // Ask again every few seconds until the model is in memory.
  useEffect(() => {
    if (status !== 'loading') return;
    const timer = setInterval(() => void connect(), 3000);
    return () => clearInterval(timer);
  }, [status, connect]);

  // Outside models are assumed to see images and call tools; their thinking is not ours to set.
  const outside = !!info?.externalModels.includes(settings.externalModel);
  const caps = outside ? OUTSIDE_CAPS : (info?.capabilities ?? null);
  const chat = useChat(settings, caps, connect, !!info?.agent);
  const currentId = chat.current?.id;

  useEffect(() => {
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => (document.documentElement.dataset.theme = settings.theme === 'system' ? (dark.matches ? 'dark' : 'light') : settings.theme);
    apply();
    dark.addEventListener('change', apply);
    return () => dark.removeEventListener('change', apply);
  }, [settings.theme]);

  useEffect(() => {
    if (new URLSearchParams(location.search).has('nocss')) return;
    const style = document.createElement('style');
    style.textContent = settings.customCss;
    document.head.append(style);
    return () => style.remove();
  }, [settings.customCss]);

  useEffect(() => {
    if (currentId) setTabs((t) => (t.includes(currentId) ? t : [...t, currentId]));
    follow.current = true;
    setAtBottom(true);
  }, [currentId]);

  // A message written while the model loads waits here, then goes by itself.
  const [waiting, setWaiting] = useState<{ text: string; files: Attachment[] } | null>(null);
  useEffect(() => {
    if (status !== 'ok' || !waiting || chat.generating) return;
    setWaiting(null);
    void chat.send(waiting.text, waiting.files);
  }, [status, waiting, chat]);

  const toBottom = () => scroller.current?.scrollTo({ top: scroller.current.scrollHeight });

  useLayoutEffect(() => {
    if (follow.current && !settings.disableAutoScroll) toBottom();
  }, [chat.visible, settings.disableAutoScroll]);

  const openChat = (id: string | null) => {
    setDrawer(false);
    void chat.open(id);
  };

  const closeTab = (id: string) => {
    const rest = tabs.filter((t) => t !== id);
    setTabs(rest);
    if (id === currentId) openChat(rest.at(-1) ?? null);
  };

  const openTabs = tabs.flatMap((id) => chat.conversations.find((c) => c.id === id) ?? []);
  const empty = !chat.visible.length;

  const composer = (
    <Composer
      settings={settings}
      caps={caps}
      externalModels={info?.externalModels ?? []}
      onMode={info?.agent && settings.agentTools && settings.toolsEnabled ? (permissionMode) => update({ permissionMode }) : undefined}
      ready={status === 'ok' || (status === 'loading' && !waiting)}
      generating={chat.generating}
      models={info?.admin ? models : []}
      onPickModel={(id) => {
        update({ externalModel: id.includes('::') ? id : '' });
        if (id && !id.includes('::')) void api.modelAction(key, 'load', id).then(connect, connect);
      }}
      onThinking={(thinking) => update({ thinking })}
      onSend={(text, files) => {
        follow.current = true;
        if (status !== 'loading') return chat.send(text, files);
        setWaiting({ text, files });
        return Promise.resolve(true);
      }}
      onStop={chat.stop}
    />
  );

  const banners = (
    <>
      {status === 'down' && (
        <div className="banner error" role="alert">
          <AlertTriangle size={16} />
          <div><strong>Server unavailable</strong><p>{statusText}</p></div>
          <button onClick={() => void connect()}><RefreshCw size={13} /> Retry</button>
        </div>
      )}
      {status === 'loading' && (
        <div className="banner" role="status">
          <RefreshCw size={16} />
          <div>
            <strong>Loading the model</strong>
            <p>From a flash disk this can take several minutes. Keep the black window open.</p>
            {waiting && <p>Will send when ready: {waiting.text || 'your files'}</p>}
          </div>
          {waiting && <button onClick={() => setWaiting(null)}><X size={13} /> Cancel</button>}
        </div>
      )}
      {status === 'unauthorized' && (
        <div className="banner" role="alert">
          <KeyRound size={16} />
          <div><strong>API key needed</strong><p>{statusText}</p></div>
          <button onClick={() => setShowSettings(true)}>Open settings</button>
        </div>
      )}
      {chat.error && (
        <div className="banner error" role="alert">
          <AlertTriangle size={16} />
          <div><strong>Could not answer</strong><p>{chat.error}</p></div>
          <button aria-label="Dismiss" onClick={chat.dismissError}><X size={13} /></button>
        </div>
      )}
    </>
  );

  return (
    <div className="app">
      <button className="round hamburger" aria-label="Open menu" onClick={() => setDrawer(true)}><Menu size={20} /></button>
      {drawer && <div className="scrim" onClick={() => setDrawer(false)} />}
      <Sidebar
        chat={chat}
        open={drawer}
        onNew={() => openChat(null)}
        onOpen={openChat}
        onSettings={() => {
          setDrawer(false);
          setShowSettings(true);
        }}
      />
      <main>
        {settings.conversationTabs && openTabs.length > 0 && (
          <div className="tabs" role="tablist">
            {openTabs.map((c) => (
              <div key={c.id} className={c.id === currentId ? 'current' : ''}>
                <button role="tab" aria-selected={c.id === currentId} onClick={() => openChat(c.id)}>{c.title}</button>
                <button aria-label={`Close tab ${c.title}`} onClick={() => closeTab(c.id)}><X size={13} /></button>
              </div>
            ))}
          </div>
        )}
        {empty ? (
          <div className="welcome">
            <h1>Hello there</h1>
            <p>Type a message or upload files to get started</p>
            {banners}
            {composer}
          </div>
        ) : (
          <>
            <div
              className="scroller" ref={scroller}
              onScroll={(e) => {
                const el = e.currentTarget;
                const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
                follow.current = bottom;
                setAtBottom(bottom);
              }}
            >
              <div className="column">
                <Messages chat={chat} showWork={settings.showWork} showStats={settings.showStats} />
              </div>
            </div>
            <div className="dock column">
              {!atBottom && <button className="round jump" aria-label="Scroll to bottom" onClick={toBottom}><ArrowDown size={16} /></button>}
              {banners}
              {composer}
            </div>
          </>
        )}
      </main>
      {showSettings && (
        <SettingsModal
          settings={settings}
          update={update}
          caps={caps}
          admin={!!info?.admin}
          onDataChanged={chat.reload}
          onModelsChanged={() => void connect()}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  );
}
