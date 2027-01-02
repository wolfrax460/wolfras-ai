import { StatusBar } from './ui/StatusBar';
import { AlertTriangle, ArrowDown, KeyRound, Menu, Power, RefreshCw, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { accentVariables } from './lib/accent';
import { liveLabel, segmentsOf, summary, type Step } from './lib/activity';
import * as api from './lib/api';
import * as approval from './lib/approval';
import { storeSettings, uid } from './lib/db';
import { modelName } from './lib/models';
import type { Attachment, ModelEntry, ServerInfo, Settings } from './lib/types';
import { useChat } from './lib/useChat';
import { useRemote } from './lib/useRemote';
import { Composer } from './ui/Composer';
import { FirstRun } from './ui/FirstRun';
import { Messages } from './ui/Messages';
import { LiveView, type LiveTab, type ToolStep } from './ui/LiveView';
import { SettingsModal, type Tab } from './ui/Settings';
import { ApprovalCard, Palette, Rail, TopBar, type Section } from './ui/Shell';
import { Sidebar } from './ui/Sidebar';
import { TaskHeader, type Todo, todosOf } from './ui/TaskHeader';

type Status = 'checking' | 'ok' | 'loading' | 'off' | 'down' | 'unauthorized';

const OUTSIDE_CAPS = { vision: true, audio: false, reasoning: false, tools: true, contextSize: null };

export function App({ initial }: { initial: Settings }) {
  const [settings, setSettings] = useState(initial);
  const [status, setStatus] = useState<Status>('checking');
  const [statusText, setStatusText] = useState('');
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [models, setModels] = useState<ModelEntry[]>([]);
  const [settingsTab, setSettingsTab] = useState<Tab | null>(null);
  const [panel, setPanel] = useState<'chats' | 'tasks' | 'files'>('chats');
  const [liveOpen, setLiveOpen] = useState(() => innerWidth > 1100);
  const [liveTab, setLiveTab] = useState<LiveTab>('Code');
  const [file, setFile] = useState<{ path: string; text: string } | null>(null);
  const [changes, setChanges] = useState<api.FileChange[]>([]);
  const [palette, setPalette] = useState(false);
  const [queue, setQueue] = useState<{ id: string; text: string; files: Attachment[]; target: string | null }[]>([]);
  const [finished, setFinished] = useState<string[]>([]);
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
      setStatus(outside ? 'ok' : next.off ? 'off' : next.loading ? 'loading' : up ? 'ok' : 'down');
      // With the offline model off, go straight to an outside one if there is one.
      if (next.off && !outside && next.externalModels.length) update({ externalModel: next.externalModels[0]! });
      if (!up && !outside) setStatusText('The local model is not running. Start it, or pick an outside model.');
      // The model list needs llama-server.
      setModels(next.admin && up ? (await api.listModels(key)).models : []);
    } catch (e) {
      const unauthorized = e instanceof api.ApiError && (e.status === 401 || e.status === 429);
      setStatus(unauthorized ? 'unauthorized' : 'down');
      setStatusText(unauthorized ? (e as Error).message : 'Server is not running or unreachable');
      if (unauthorized) setInfo(null);
    }
  }, [key, update]);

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

  const switchLocal = useCallback(
    async (on: boolean) => {
      try {
        await api.setLocalModel(key, on);
        if (on) {
          external.current = '';
          update({ externalModel: '' });
        }
      } catch (e) {
        alert((e as Error).message);
      }
      await connect();
    },
    [key, update, connect],
  );

  // Outside models are assumed to see images and call tools; their thinking is not ours to set.
  const outside = !!info?.externalModels.includes(settings.externalModel);
  const capsFor = useCallback(
    (model: string) => (info?.externalModels.includes(model) ? OUTSIDE_CAPS : (info?.capabilities ?? null)),
    [info],
  );
  const caps = capsFor(settings.externalModel);
  // The folder picked for a chat not yet started, and this computer's default.
  const [newFolder, setNewFolder] = useState<string>();
  const [home, setHome] = useState<{ folder: string; chosen: boolean; path?: string } | null>(null);
  const chat = useChat(settings, capsFor, connect, !!info?.agent, newFolder);
  const currentId = chat.current?.id;
  const chatFolder = chat.current ? chat.current.folder : newFolder;
  const shownFolder = chatFolder ?? home?.folder ?? '';
  useEffect(() => {
    if (info?.agent) api.agentFolder(key).then(setHome, () => {});
  }, [info?.agent, key]);

  useEffect(() => {
    for (const [name, value] of Object.entries(accentVariables(settings.accent))) document.documentElement.style.setProperty(name, value);
  }, [settings.accent]);

  useEffect(() => {
    // zoom (not a CSS transform) keeps layout, scrollbars and click targets correct at any size.
    (document.documentElement.style as unknown as { zoom: string }).zoom = String(settings.uiScale);
  }, [settings.uiScale]);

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

  // Opening a chat brings back the model it was using.
  const chatModel = chat.current?.model;
  useEffect(() => {
    if (chatModel !== undefined && (chatModel === '' || info?.externalModels.includes(chatModel))) update({ externalModel: chatModel });
  }, [currentId]);

  // Messages written while the model loads or their chat is busy, sent in order.
  const sendingQueued = useRef(false);
  useEffect(() => {
    const first = queue.find((q) => !(q.target && chat.isRunning(q.target)));
    if (status !== 'ok' || !first || sendingQueued.current) return;
    sendingQueued.current = true;
    setQueue((q) => q.filter((x) => x !== first));
    void chat.send(first.text, first.files, first.target).finally(() => (sendingQueued.current = false));
  }, [status, queue, chat]);

  const wasRunning = useRef<string[]>([]);
  const runningIds = chat.running.map((r) => r.id).join(' ');
  useEffect(() => {
    const before = wasRunning.current;
    wasRunning.current = runningIds ? runningIds.split(' ') : [];
    for (const done of before.filter((id) => !wasRunning.current.includes(id))) {
      approval.endTask(done);
      setFinished((list) => [done, ...list.filter((id) => id !== done)]);
    }
  }, [runningIds]);

  // Everything the tools did in the chat on screen.
  const steps = useMemo(
    () => segmentsOf(chat.visible).flatMap((x) => (x.kind === 'steps' ? x.steps.filter((t): t is ToolStep => t.kind === 'tool') : [])),
    [chat.visible],
  );
  const results = steps.filter((t) => t.result !== undefined).length;
  const agentOn = !!info?.agent;
  const refreshChanges = useCallback(() => {
    if (agentOn) void api.agentChanges(key, chatFolder).then((r) => setChanges(r.changes), () => {});
  }, [agentOn, key, chatFolder]);
  useEffect(refreshChanges, [refreshChanges, results, chat.generating]);

  const todos: Todo[] = todosOf(steps.findLast((t) => t.name === 'todo_write')?.args);

  const timings = chat.visible.findLast((m) => m.timings)?.timings;
  const used = timings ? (timings.prompt_n ?? 0) + (timings.cache_n ?? 0) + (timings.predicted_n ?? 0) : null;

  const stopAll = () => {
    setQueue([]);
    chat.stopAll();
    if (agentOn) void api.agentStop(key).catch(() => {});
  };

  const undo = () => {
    if (!confirm('Put back every file the AI changed since Wolfras started? Changes made by commands are not undone.')) return;
    void api.agentUndo(key).then(refreshChanges, (e: Error) => alert(e.message));
  };

  const openFile = (path: string) => {
    void api.agentCall(key, 'read_file', { path }, false, undefined, chatFolder).then((r) => {
      setFile({ path, text: r.text ?? '' });
      setLiveTab('Code');
      setLiveOpen(true);
      setDrawer(false);
    });
  };

  const openLive = (tab: LiveTab) => {
    setLiveTab(tab);
    setLiveOpen(true);
    setDrawer(false);
  };

  // Claude on claude.ai may be working here: watch, and open its tab when it does something.
  const [claude, setClaude] = useState<api.ConnectorView | null>(null);
  const claudeSeen = useRef<number | null>(null);
  const claudeOn = !!claude?.settings.enabled;
  useEffect(() => {
    if (!agentOn) return;
    let live = true;
    const read = () =>
      void api.connectorView(key).then(
        (v) => {
          if (!live) return;
          setClaude(v);
          const last = Math.max(v.activity.at(-1)?.id ?? 0, v.messages.at(-1)?.id ?? 0);
          if (claudeSeen.current !== null && last > claudeSeen.current) {
            setLiveTab('Claude');
            setLiveOpen(true);
          }
          claudeSeen.current = last;
        },
        () => {},
      );
    read();
    const timer = setInterval(read, claudeOn ? 1500 : 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [agentOn, key, claudeOn]);

  const openSettings = (tab: Tab) => {
    setDrawer(false);
    setSettingsTab(tab);
  };

  const pick = (section: Section) => {
    if (section === 'new') openChat(null);
    else if (section === 'chats' || section === 'tasks' || section === 'files') setPanel(section);
    else if (section === 'terminal') openLive('Terminal');
    else if (section === 'browser') openLive('Browser');
    else if (section === 'models') openSettings('Models');
    else if (section === 'tools') openSettings('MCP');
    else if (section === 'settings') openSettings('General');
    else update({ theme: document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark' });
  };

  // On a narrow window the live view would cover the chat, so it closes until asked for.
  useEffect(() => {
    const narrow = matchMedia('(max-width: 1100px)');
    const fit = () => setLiveOpen(!narrow.matches);
    narrow.addEventListener('change', fit);
    return () => narrow.removeEventListener('change', fit);
  }, []);

  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    addEventListener('keydown', shortcut);
    return () => removeEventListener('keydown', shortcut);
  }, []);

  const toBottom = () => scroller.current?.scrollTo({ top: scroller.current.scrollHeight });

  useLayoutEffect(() => {
    if (follow.current && !settings.disableAutoScroll) toBottom();
  }, [chat.visible, settings.disableAutoScroll]);

  const openChat = (id: string | null) => {
    setDrawer(false);
    setNewFolder(undefined);
    void chat.open(id);
  };

  const closeTab = (id: string) => {
    const rest = tabs.filter((t) => t !== id);
    setTabs(rest);
    if (id === currentId) openChat(rest.at(-1) ?? null);
  };

  const openTabs = tabs.flatMap((id) => chat.conversations.find((c) => c.id === id) ?? []);
  const empty = !chat.visible.length;

  const pickModel = (id: string) => {
    update({ externalModel: id.includes('::') ? id : '' });
    void chat.setModel(id.includes('::') ? id : '');
    if (id && !id.includes('::')) {
      external.current = '';
      void api.modelAction(key, 'load', id).then(connect, connect);
    }
  };
  const enqueue = (text: string, files: Attachment[], target: string | null) => setQueue((q) => [...q, { id: uid(), text, files, target }]);

  // --- phone remote control (the desktop app only) ---
  const remoteOn = !!window.wolfrasDesktop && !!claude?.settings.remote;
  useEffect(() => {
    void window.wolfrasDesktop?.keepAwake(remoteOn);
  }, [remoteOn]);
  const modelChoices = [
    ...(info?.admin ? models.map((m) => ({ id: m.id, label: modelName(m.id, settings.modelNames) })) : []),
    ...(info?.externalModels ?? []).map((id) => ({ id, label: id.replace('::', ': ') })),
  ];
  const short = (text: string) => (text.length > 6000 ? `${text.slice(0, 6000)}\n…` : text);
  const latest = useRef({ chat, status, chatFolder });
  latest.current = { chat, status, chatFolder };
  useRemote(
    remoteOn,
    key,
    () => {
      const open = chat.current;
      const mineRunning = running.some((r) => r.id === open?.id);
      const items: { kind: string; text: string; path?: string }[] = [];
      let replies: typeof chat.visible = [];
      // A path to open on the phone, when a segment touched exactly one file.
      const pathOf = (stepsList: Step[]) => {
        const paths = new Set<string>();
        for (const s of stepsList) {
          if (s.kind !== 'tool' || !['read_file', 'write_file', 'edit_file'].includes(s.name)) continue;
          try {
            const p = (JSON.parse(s.args) as { path?: unknown }).path;
            if (typeof p === 'string' && p) paths.add(p);
          } catch { /* not JSON: no path to offer */ }
        }
        return paths.size === 1 ? [...paths][0] : undefined;
      };
      const flush = () => {
        for (const part of segmentsOf(replies)) {
          // While it runs, a step with no result yet is not one that failed.
          const shownSteps = part.kind === 'steps' ? part.steps.filter((x) => !mineRunning || x.kind !== 'tool' || x.result !== undefined) : [];
          const text = part.kind === 'steps' ? summary(shownSteps) : short(part.text);
          if (text) items.push({ kind: part.kind, text, path: part.kind === 'steps' ? pathOf(shownSteps) : undefined });
        }
        replies = [];
      };
      for (const m of chat.visible) {
        if (m.role !== 'user') replies.push(m);
        else {
          flush();
          items.push({ kind: 'user', text: short(m.content || 'Attached files') });
        }
      }
      flush();
      const mine = running.find((r) => r.id === open?.id);
      return {
        accent: accentVariables(settings.accent),
        chats: chat.conversations.slice(0, 40).map((c) => {
          const live = running.find((r) => r.id === c.id);
          return { id: c.id, title: c.title, running: !!live, label: live?.status ?? '', done: live?.steps?.done ?? 0, total: live?.steps?.total ?? 0, updatedAt: c.updatedAt };
        }),
        open: {
          id: open?.id ?? null,
          title: open?.title ?? '',
          items: items.slice(-40),
          todos: todos.slice(0, 30),
          running: !!mine,
          label: mine?.status ?? '',
        },
        approvals: approval.all().slice(0, 5).map((a) => ({
          id: a.id,
          name: a.name,
          chat: a.chat?.title ?? '',
          // All of it, or the phone may only say no.
          ...((detail) => ({ detail: detail.slice(0, 20_000), cut: detail.length > 20_000 }))(typeof a.args.command === 'string' ? a.args.command : JSON.stringify(a.args, null, 2)),
          root: approval.runsAsRoot(a.args),
          sandboxed: a.sandboxed,
        })),
        models: modelChoices,
        model: settings.externalModel || (models.find((m) => m.active)?.id ?? ''),
        modelLabel,
        folder: shownFolder || (home?.path ?? ''),
        modeLabel: { ask: 'Ask first', edits: 'Auto-edit files', auto: 'Auto in sandbox', plan: 'Plan only', bypass: 'Bypass permissions' }[settings.permissionMode],
        bypass: settings.permissionMode === 'bypass',
        problem: chat.error || (status === 'ok' ? '' : status === 'loading' ? 'The model is loading.' : status === 'off' ? 'The offline model is off on the computer.' : 'The app has a problem. Check the computer.'),
      };
    },
    async (command) => {
      const now = () => latest.current.chat;
      const id = typeof command.chat === 'string' ? command.chat : null;
      switch (command.type) {
        case 'open':
          // A folder picked for an unstarted chat does not carry over.
          setNewFolder(undefined);
          await now().open(id);
          return '';
        case 'send': {
          const text = String(command.text ?? '').trim();
          const photo = command.image;
          if (!text && !photo) throw new Error('The message is empty');
          if (photo && !caps?.vision) throw new Error('The current model cannot see images.');
          const files = photo ? [{ id: uid(), kind: 'image' as const, name: 'photo.jpg', images: [`data:${photo.mimeType};base64,${photo.data}`] }] : [];
          if (id && !now().conversations.some((c) => c.id === id)) throw new Error('That chat was deleted on the computer.');
          const hold = (why: string) => {
            if (!id && queue.some((q) => q.target === null)) throw new Error('A new chat is already waiting to start.');
            enqueue(text, files, id);
            return why;
          };
          if (id && now().isRunning(id)) {
            if (command.queue || !now().steer(text, files, id)) return hold('Queued: it is sent after this reply.');
          } else if (latest.current.status !== 'ok') return hold('Waiting: it is sent when the model is ready.');
          else if (id) {
            follow.current = true;
            // Named, so a click on the computer cannot redirect it.
            if (!(await now().send(text, files, id))) return hold('Queued: that chat is busy.');
          } else {
            setNewFolder(undefined);
            await now().open(null);
            await new Promise((r) => setTimeout(r, 100));
            if (now().current) throw new Error('The computer switched chats just then. Try again.');
            follow.current = true;
            void now().send(text, files);
          }
          return '';
        }
        case 'stop':
          if (id) now().stopChat(id);
          return '';
        case 'stopAll':
          stopAll();
          return '';
        case 'approve': {
          const waiting = approval.all().find((a) => a.id === command.id);
          if (!waiting) throw new Error('That question was already answered.');
          waiting.answer(command.allowed === true);
          return '';
        }
        case 'model':
          if (!modelChoices.some((m) => m.id === command.id)) throw new Error('No such model');
          pickModel(command.id!);
          return '';
        case 'files':
        case 'file': {
          // The chat the phone is looking at, whatever the computer shows now.
          const chat = now().conversations.find((c) => c.id === id);
          if (id && !chat) throw new Error('That chat was deleted on the computer.');
          const folder = chat ? chat.folder : latest.current.chatFolder;
          const path = String(command.path ?? '');
          if (command.type === 'file') return (await api.fileContent(key, folder, path)).text.slice(0, 100_000);
          return JSON.stringify((await api.listFiles(key, folder, path)).entries.slice(0, 500));
        }
        default:
          throw new Error('Unknown command');
      }
    },
  );

  const composer = (
    <Composer
      settings={settings}
      caps={caps}
      apiKey={key}
      voice={!!info?.voice}
      externalModels={info?.externalModels ?? []}
      onMode={info?.agent && settings.agentTools && settings.toolsEnabled
        ? (permissionMode) => {
            const warning = 'Bypass permissions: the AI will run commands, change files and send data without asking, on this computer, as root if it wants. A web page it reads could trick it into doing harm. Turn it on?';
            if (permissionMode !== 'bypass' || confirm(warning)) update({ permissionMode });
          }
        : undefined}
      ready={status === 'ok' || status === 'loading'}
      generating={chat.generating}
      models={info?.admin ? models : []}
      onPickModel={pickModel}
      localOff={!!info?.off}
      onAddApi={info?.admin ? () => openSettings('Models') : undefined}
      onThinking={(thinking) => update({ thinking })}
      onSend={(text, files) => {
        follow.current = true;
        if (chat.generating && chat.steer(text, files)) return Promise.resolve(true);
        if (status === 'ok') return chat.send(text, files);
        enqueue(text, files, chat.current?.id ?? null);
        return Promise.resolve(true);
      }}
      onStop={chat.stop}
      onQueue={(text, files) => enqueue(text, files, chat.current?.id ?? null)}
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
            {queue.length > 0 && <p>Your message is queued and will send by itself.</p>}
          </div>
        </div>
      )}
      {status === 'off' && (
        <div className="banner" role="status">
          <Power size={16} />
          <div>
            <strong>The offline model is off</strong>
            <p>{info?.admin ? 'It uses no memory. Turn it on, or add an API key for an outside model.' : 'Ask the owner to turn it on.'}</p>
          </div>
          {info?.admin && (
            <>
              <button onClick={() => void switchLocal(true)}>Turn on</button>
              <button onClick={() => openSettings('Models')}>Add API key</button>
            </>
          )}
        </div>
      )}
      {status === 'unauthorized' && (
        <div className="banner" role="alert">
          <KeyRound size={16} />
          <div><strong>API key needed</strong><p>{statusText}</p></div>
          <button onClick={() => openSettings('General')}>Open settings</button>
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

  const modelLabel = outside
    ? settings.externalModel.replace('::', ': ')
    : modelName(models.find((m) => m.active)?.id ?? 'Wolfras AI', settings.modelNames);
  const running = chat.running.map((r) => {
    const call = segmentsOf(r.messages)
      .flatMap((x) => (x.kind === 'steps' ? x.steps.filter((t): t is ToolStep => t.kind === 'tool') : []))
      .findLast((t) => t.name === 'todo_write');
    const list = todosOf(call?.args);
    return { id: r.id, status: liveLabel(r.messages), steps: list.length ? { done: list.filter((t) => t.done).length, total: list.length } : null };
  });

  return (
    <div className="app">
      <TopBar
        apiKey={key}
        admin={!!info?.admin}
        agent={agentOn && settings.agentTools && settings.toolsEnabled}
        folder={shownFolder}
        onFolder={(folder) => (chat.current ? void chat.setFolder(folder) : setNewFolder(folder))}
        model={modelLabel}
        speed={timings?.predicted_per_second ?? null}
        busy={chat.running.length > 0 || queue.length > 0}
        onSearch={() => setPalette(true)}
        onStopAll={stopAll}
      />
      <div className="workspace">
        <button className="round hamburger" aria-label="Open menu" onClick={() => setDrawer(true)}><Menu size={20} /></button>
        {drawer && <div className="scrim" onClick={() => setDrawer(false)} />}
        <div className={`drawer ${drawer ? 'open' : ''}`}>
          <Rail active={panel} agent={agentOn} onPick={pick} />
          <Sidebar
            chat={chat}
            panel={panel}
            running={running}
            queue={queue.map((q) => ({
              id: q.id,
              text: q.text,
              label: status === 'loading' ? 'Waits for the model to load' : 'Waits for this chat to finish',
            }))}
            finished={finished}
            apiKey={key}
            folder={chatFolder}
            onNew={() => openChat(null)}
            onOpen={openChat}
            onUnqueue={(id) => setQueue((q) => q.filter((x) => x.id !== id))}
            onFile={openFile}
          />
        </div>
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
          <TaskHeader todos={todos} running={chat.generatingHere} canUndo={changes.length > 0} onUndo={undo} />
          {empty ? (
            <div className="welcome">
              <h1>Hello there</h1>
              <p>Type a message or upload files to get started</p>
              {banners}
              <ApprovalCard />
              {composer}
              <div className="starters">
                {['Explain what is in my workspace folder', 'Find and fix errors in my project', 'Run my app and show me the log', 'Continue where I left off'].map((p) => (
                  <button key={p} type="button" className="button" onClick={() => window.dispatchEvent(new CustomEvent('wolfras-prompt', { detail: p }))}>{p}</button>
                ))}
              </div>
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
                  <Messages apiKey={settings.apiKey} chat={chat} showWork={settings.showWork} showStats={settings.showStats} />
                </div>
              </div>
              <div className="dock column">
                {!atBottom && <button className="round jump" aria-label="Scroll to bottom" onClick={toBottom}><ArrowDown size={16} /></button>}
                {banners}
                <ApprovalCard />
                {chat.steering > 0 && <p className="help" role="status">Your message goes to the AI at its next step.</p>}
                {composer}
              </div>
            </>
          )}
        </main>
        {liveOpen && (
          <LiveView
            apiKey={key}
            admin={agentOn}
            folder={chatFolder}
            shownFolder={shownFolder}
            defaultFolder={home?.path ?? ''}
            tab={liveTab}
            onTab={setLiveTab}
            onClose={() => setLiveOpen(false)}
            steps={steps}
            changes={changes}
            claude={claude}
            onClaudeSettings={() => openSettings('Claude')}
            file={file}
            onCloseFile={() => setFile(null)}
            used={used}
            size={caps?.contextSize ?? null}
          />
        )}
      </div>
      <StatusBar remote={remoteOn} apiKey={key} admin={!!info?.admin} folder={shownFolder || (home?.path ?? '')} running={chat.running.length} />
      {agentOn && settings.agentTools && settings.toolsEnabled && home && !home.chosen && (
        <FirstRun apiKey={key} onDone={(folder) => setHome({ folder, chosen: true })} />
      )}
      {palette && (
        <Palette
          onClose={() => setPalette(false)}
          commands={[
            { label: 'New task', run: () => openChat(null) },
            { label: 'Stop everything', run: stopAll },
            { label: 'Switch light or dark mode', run: () => pick('theme') },
            { label: 'Show file changes', run: () => openLive('Code') },
            { label: 'Open the terminal view', run: () => openLive('Terminal') },
            { label: 'Browse the files', run: () => openLive('Files') },
            { label: 'Open the browser view', run: () => openLive('Browser') },
            { label: 'Manage models', run: () => openSettings('Models') },
            { label: 'Add an external API key', run: () => openSettings('Models') },
            { label: 'Tools and MCP servers', run: () => openSettings('MCP') },
            { label: 'Open settings', run: () => openSettings('General') },
            ...chat.conversations.map((c) => ({ label: `Chat: ${c.title}`, run: () => openChat(c.id) })),
          ]}
        />
      )}
      {settingsTab && (
        <SettingsModal
          start={settingsTab}
          localOn={!info?.off}
          onLocal={(on) => void switchLocal(on)}
          settings={settings}
          update={update}
          caps={caps}
          voice={!!info?.voice}
          admin={!!info?.admin}
          onDataChanged={chat.reload}
          onModelsChanged={() => void connect()}
          onClose={() => setSettingsTab(null)}
        />
      )}
    </div>
  );
}
