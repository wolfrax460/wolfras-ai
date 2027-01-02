/**
 * The computer's end of the Wolfras Connector (connector/relay.mjs). It asks the owner's server
 * for work from claude.ai, does it inside the shared folders, and records it for the Claude tab.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { createShell } from './agent/shell.js';
import { ToolError, Workspace } from './agent/workspace.js';
import type { Config } from './config.js';

export type Permission = 'off' | 'ask' | 'allow';

export interface ConnectorSettings {
  enabled: boolean;
  url: string;
  token: string;
  folders: string[];
  writes: Permission;
  commands: Permission;
  /** The owner's phone may drive the desktop app. */
  remote: boolean;
  /** Changing it signs every phone out. */
  phones: string;
}

export interface Activity {
  id: number;
  time: number;
  tool: string;
  folder: string;
  /** The path, command or search. */
  detail: string;
  state: 'waiting for you' | 'working' | 'done' | 'failed';
  result: string;
  /** For a changed file. */
  change?: { before: string; after: string };
}

export interface ImageData {
  mimeType: string;
  /** Base64, no data: prefix. */
  data: string;
}

export interface Message {
  /** Shares one count with Activity, so the two sort into one timeline. */
  id: number;
  time: number;
  from: 'you' | 'claude';
  text: string;
  /** Claude has received it. */
  read: boolean;
  /** A photo sent along with the text. */
  image?: ImageData;
}

export type Approve = (title: string, detail: string) => Promise<boolean>;

const EMPTY: ConnectorSettings = { enabled: false, url: '', token: '', folders: [], writes: 'ask', commands: 'ask', remote: false, phones: '' };
const APPROVAL_SECONDS = 60;
const SHOWN = 4000;
/** How long the app has to carry out something the phone asked. */
const REMOTE_SECONDS = 20;
/** How long the app's request for phone commands is held open. */
const HOLD_SECONDS = 20;
/** Below the time a tool call may take. */
const WAIT_SECONDS = 45;

/** Asks through the desktop app, which shows a box on the computer. */
function desktopApprove(): Approve | null {
  if (!process.send) return null;
  let next = 1;
  return (title, detail) =>
    new Promise((done) => {
      const id = `${process.pid}-${next++}`;
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        process.off('message', listen);
        done(ok);
      };
      const listen = (m: unknown) => {
        const reply = m as { type?: string; id?: string; ok?: boolean };
        if (reply?.type === 'approved' && reply.id === id) finish(reply.ok === true);
      };
      const timer = setTimeout(() => finish(false), (APPROVAL_SECONDS + 5) * 1000);
      process.on('message', listen);
      process.send!({ type: 'approve', id, title, detail, seconds: APPROVAL_SECONDS });
    });
}

const inside = (parent: string, child: string) => {
  const rel = relative(parent, child);
  return rel === '' || !(rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel));
};

export function createConnector(config: Config, approve: Approve | null = desktopApprove(), waitSeconds = WAIT_SECONDS) {
  const file = join(config.dataDir, 'connector.json');
  const historyFile = join(config.dataDir, 'connector-history.json');
  let settings: ConnectorSettings = { ...EMPTY };
  try {
    settings = { ...EMPTY, ...JSON.parse(readFileSync(file, 'utf8')) };
  } catch {
    // Not set up yet.
  }
  let count = 0;
  const activity: Activity[] = [];
  // Kept across restarts, so the Claude tab still shows what it worked on before. Local file only,
  // never sent anywhere else, and capped the same way the in-memory lists are.
  const messages: Message[] = [];
  try {
    const saved = JSON.parse(readFileSync(historyFile, 'utf8')) as { activity?: Activity[]; messages?: Message[]; count?: number };
    if (Array.isArray(saved.activity)) activity.push(...saved.activity);
    if (Array.isArray(saved.messages)) messages.push(...saved.messages);
    count = typeof saved.count === 'number' ? saved.count : 0;
    // A run still "working" when the app last closed never finished; say so rather than leave it stuck.
    for (const entry of activity) if (entry.state === 'working' || entry.state === 'waiting for you') entry.state = 'failed', entry.result = 'Wolfras AI was closed before this finished.';
  } catch {
    // Nothing saved yet.
  }
  let historyTimer: ReturnType<typeof setTimeout> | null = null;
  function persistHistory(): void {
    // Coalesces bursts (e.g. several activity updates in a row) into one write.
    if (historyTimer) return;
    historyTimer = setTimeout(() => {
      historyTimer = null;
      try {
        mkdirSync(config.dataDir, { recursive: true });
        writeFileSync(historyFile, JSON.stringify({ activity, messages, count }), { mode: 0o600 });
      } catch {
        // Not fatal: the Claude tab still works, it just won't survive a restart this time.
      }
    }, 200);
  }
  let wake: (() => void) | null = null;
  let waitedAt = 0;

  /** Hands over what the owner typed (and any photos) since last time. */
  function unread(): { text: string; images: ImageData[] } {
    const fresh = messages.filter((m) => m.from === 'you' && !m.read);
    for (const m of fresh) m.read = true;
    if (fresh.length) persistHistory();
    return { text: fresh.map((m) => m.text).join('\n\n'), images: fresh.flatMap((m) => (m.image ? [m.image] : [])) };
  }

  async function chat(name: string, args: Record<string, unknown>): Promise<{ text: string; images: ImageData[] }> {
    if (name === 'reply_to_user') {
      const text = str(args, 'text').slice(0, 20_000);
      keep(messages, { id: ++count, time: Date.now(), from: 'claude', text, read: true });
      return { text: 'Shown to the user. Call wait_for_message if you are listening for more.', images: [] };
    }
    wake?.(); // only one wait at a time
    if (!messages.some((m) => m.from === 'you' && !m.read)) {
      await new Promise<void>((done) => {
        const finish = () => {
          clearTimeout(timer);
          if (wake === finish) wake = null;
          done();
        };
        const timer = setTimeout(finish, waitSeconds * 1000);
        wake = finish;
      });
    }
    waitedAt = Date.now();
    const { text, images } = unread();
    return { text: text ? `The user typed this in Wolfras AI:\n${text}` : 'No message yet.', images };
  }

  const keep = <T>(list: T[], item: T) => {
    list.push(item);
    if (list.length > 50) list.shift();
    persistHistory();
  };

  // --- the phone ---
  const fromPhone: { id: string; command: Record<string, unknown> }[] = [];
  const answers = new Map<string, (result: { ok: boolean; text: string }) => void>();
  let collector: ((list: typeof fromPhone) => void) | null = null;

  function deliver() {
    if (collector && fromPhone.length) collector(fromPhone.splice(0));
  }

  /** Waits for the desktop app to carry it out. */
  const forPhone = (command: Record<string, unknown>) =>
    new Promise<{ ok: boolean; text: string }>((done) => {
      if (!settings.remote) return done({ ok: false, text: 'Remote control is off on the computer.' });
      const item = { id: randomBytes(12).toString('hex'), command };
      const finish = (result: { ok: boolean; text: string }) => {
        clearTimeout(timer);
        answers.delete(item.id);
        // Never carried out after the phone was told it failed.
        const at = fromPhone.indexOf(item);
        if (at >= 0) fromPhone.splice(at, 1);
        done(result);
      };
      const timer = setTimeout(() => finish({ ok: false, text: 'No answer from Wolfras AI. It may still be running: look at the chat before sending again.' }), REMOTE_SECONDS * 1000);
      answers.set(item.id, finish);
      fromPhone.push(item);
      deliver();
    });

  let status = 'Off';
  let loop: AbortController | null = null;
  const shells = new Map<string, ReturnType<typeof createShell>>();

  const shellFor = (folder: string) => {
    let shell = shells.get(folder);
    if (!shell) {
      const timeoutSeconds = Math.min(config.commandTimeoutSeconds, 100);
      shell = createShell({ root: config.rootDir, allowHostShell: true, timeoutSeconds }, new Workspace(folder));
      shells.set(folder, shell);
    }
    return shell;
  };

  /** A shared folder must not hold the app's own keys, nor be a whole drive. */
  function checkFolder(folder: string): string {
    if (typeof folder !== 'string' || !isAbsolute(folder) || !existsSync(folder) || !statSync(folder).isDirectory()) {
      throw new ToolError(`Not a folder on this computer: ${folder}`);
    }
    const real = realpathSync(folder);
    if (real === parse(real).root) throw new ToolError('Share a folder, not a whole drive.');
    for (const own of [config.rootDir, config.dataDir]) {
      const mine = existsSync(own) ? realpathSync(own) : resolve(own);
      // The workspace the app makes for its own work is fine to share.
      if (inside(mine, real) && !inside(resolve(config.workspaceDir), real)) throw new ToolError(`${folder} is part of Wolfras AI itself (it holds your keys). Choose another folder.`);
      if (inside(real, mine)) throw new ToolError(`${folder} contains Wolfras AI and its keys. Choose a folder inside it, or another one.`);
    }
    return real;
  }

  const str = (args: Record<string, unknown>, name: string, optional = false): string => {
    const value = args[name];
    if (value === undefined && optional) return '';
    if (typeof value !== 'string') throw new ToolError(`"${name}" must be text`);
    return value;
  };

  /** Stops here unless the owner's settings, and if asked the owner, allow it. */
  async function allow(permission: Permission, entry: Activity, title: string, detail: string): Promise<void> {
    if (permission === 'off') throw new ToolError('The owner has switched this off in Wolfras AI.');
    if (permission === 'allow') return;
    if (!approve) throw new ToolError('This needs a yes on the computer, and only the desktop app can ask. Nothing was done.');
    entry.state = 'waiting for you';
    const ok = await approve(title, detail.slice(0, 1500));
    entry.state = 'working';
    if (!ok) throw new ToolError(`The owner did not allow it (no answer within ${APPROVAL_SECONDS} seconds counts as no). Nothing was done.`);
  }

  async function perform(name: string, args: Record<string, unknown>, entry: Activity): Promise<string> {
    if (name === 'list_folders') {
      const shellNames = settings.commands === 'off' || !settings.folders[0] ? [] : shellFor(settings.folders[0]).targets();
      return [
        `Shared folders on ${hostname()}:`,
        ...settings.folders.map((f) => `- ${f}`),
        `Changing files: ${settings.writes}. Running commands: ${settings.commands}. ("ask" means the owner is asked on the computer.)`,
        `Shells: ${shellNames.join(', ') || 'none'}`,
      ].join('\n');
    }
    const asked = str(args, 'folder');
    if (!settings.folders.includes(asked)) throw new ToolError(`Not a shared folder. Shared: ${settings.folders.join(', ') || 'none'}`);
    const folder = checkFolder(asked);
    const files = new Workspace(folder, (_file, _name, before) => {
      entry.change = { before: (before?.toString('utf8') ?? '').slice(0, 100_000), after: '' };
    });
    const written = (path: string) => {
      if (entry.change) entry.change.after = files.read(path).slice(0, 100_000);
    };
    switch (name) {
      case 'list_files':
        return files.list(str(args, 'path', true)).map((e) => (e.dir ? `${e.name}/` : e.name)).join('\n') || '(empty)';
      case 'search_files':
        return files.search(str(args, 'query'));
      case 'read_file': {
        const lines = files.read(str(args, 'path')).split('\n');
        const from = Math.max(1, Math.trunc(Number(args.from_line)) || 1);
        const part = lines.slice(from - 1).join('\n');
        const shown = part.slice(0, 40_000);
        return part.length > shown.length ? `${shown}\n[cut: continue with from_line ${from + shown.split('\n').length - 1}]` : shown;
      }
      case 'write_file': {
        const path = str(args, 'path');
        const content = str(args, 'content');
        files.path(path); // Refused before the owner is asked.
        await allow(settings.writes, entry, `Claude wants to write ${path}`, `${folder}\n\n${content}`);
        const done = files.write(path, content);
        written(path);
        return done;
      }
      case 'edit_file': {
        const path = str(args, 'path');
        const [oldText, newText] = [str(args, 'old_text'), str(args, 'new_text')];
        files.path(path);
        await allow(settings.writes, entry, `Claude wants to change ${path}`, `${folder}\n\nReplace:\n${oldText}\n\nWith:\n${newText}`);
        const done = files.edit(path, oldText, newText);
        written(path);
        return done;
      }
      case 'run_command': {
        const command = str(args, 'command');
        const shell = shellFor(folder);
        const target = shell.choose(args.shell);
        await allow(settings.commands, entry, `Claude wants to run a command (${target})`, `In ${folder}\n\n${command}`);
        return shell.run(target, command, false);
      }
      default:
        throw new ToolError('Unknown tool');
    }
  }

  async function execute(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; text: string; messages?: string; images?: ImageData[] }> {
    if (name === 'remote') {
      const { phones, ...command } = args;
      if (phones !== settings.phones) return { ok: false, text: 'Phone access changed. Sign in again.' };
      return forPhone(command);
    }
    // Remote control alone does not let Claude in.
    if (!settings.enabled) return { ok: false, text: 'The owner has switched Claude off in Wolfras AI.' };
    if (name === 'wait_for_message' || name === 'reply_to_user') {
      try {
        const { text, images } = await chat(name, args);
        return { ok: true, text, images: images.length ? images : undefined };
      } catch (error) {
        return { ok: false, text: (error as Error).message };
      }
    }
    const entry: Activity = {
      id: ++count,
      time: Date.now(),
      tool: name,
      folder: String(args.folder ?? ''),
      detail: String(args.command ?? args.path ?? args.query ?? '').slice(0, 2000),
      state: 'working',
      result: '',
    };
    keep(activity, entry);
    try {
      const text = await perform(name, args, entry);
      entry.state = 'done';
      entry.result = text.slice(0, SHOWN);
      persistHistory();
      const fresh = unread();
      return { ok: true, text, messages: fresh.text || undefined, images: fresh.images.length ? fresh.images : undefined };
    } catch (error) {
      const text = (error as Error).message;
      entry.state = 'failed';
      entry.result = text.slice(0, SHOWN);
      delete entry.change;
      persistHistory();
      const fresh = unread();
      return { ok: false, text, messages: fresh.text || undefined, images: fresh.images.length ? fresh.images : undefined };
    }
  }

  function stop(): void {
    loop?.abort();
    loop = null;
    status = 'Off';
    collector?.([]);
    for (const answer of [...answers.values()]) answer({ ok: false, text: 'Remote control was switched off.' });
  }

  /** Sends one request to the owner's server as this computer. */
  const post = (path: string, body: unknown, signal: AbortSignal) =>
    fetch(`${settings.url}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${settings.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    });

  function start(): void {
    stop();
    if (!settings.enabled && !settings.remote) return;
    const run = new AbortController();
    loop = run;
    status = 'Connecting…';
    const { url } = settings;
    void (async () => {
      let asked = false;
      while (!run.signal.aborted) {
        try {
          if (!asked) {
            // A quick first call, so "Connected" shows at once.
            const health = await fetch(`${url}/health`, { signal: AbortSignal.any([run.signal, AbortSignal.timeout(20_000)]) });
            if (!health.ok || ((await health.json()) as { name?: string }).name !== 'wolfras-connector') throw new Error('That address is not a Wolfras Connector.');
          }
          const poll = post('/agent/poll', { computer: hostname(), remote: settings.remote, phones: settings.phones }, run.signal);
          const early = setTimeout(() => !run.signal.aborted && (status = 'Connected'), asked ? 0 : 1500);
          const answer = await poll.finally(() => clearTimeout(early));
          if (answer.status === 401) throw new Error('The server refused the computer token. Check AGENT_TOKEN.');
          if (!answer.ok) throw new Error(`The server answered ${answer.status}.`);
          const { job } = (await answer.json()) as { job: { id: string; name: string; args: Record<string, unknown> } | null };
          asked = true;
          status = 'Connected';
          if (job) {
            void execute(job.name, job.args ?? {})
              .then((result) => post('/agent/result', { id: job.id, ...result }, run.signal))
              .catch(() => {});
          }
        } catch (error) {
          if (run.signal.aborted) return;
          asked = false;
          status = `Not connected: ${(error as Error).message}`;
          await new Promise((r) => setTimeout(r, 5000));
        }
      }
    })();
  }

  function persist() {
    mkdirSync(config.dataDir, { recursive: true });
    writeFileSync(file, JSON.stringify(settings, null, 2), { mode: 0o600 });
  }

  return {
    execute,
    /** What the phone should show. Kept by the server only while remote control is on. */
    async publish(state: unknown): Promise<boolean> {
      if (!settings.remote || !loop) return false;
      return post('/agent/state', { state }, loop.signal).then((r) => r.ok, () => false);
    },
    /** The app asks what the phone wants done; the answer is held until there is something. */
    commands(gone: AbortSignal): Promise<typeof fromPhone> {
      collector?.([]);
      return new Promise((done) => {
        const finish = (list: typeof fromPhone) => {
          clearTimeout(timer);
          if (collector === finish) collector = null;
          done(list);
        };
        const timer = setTimeout(() => finish([]), HOLD_SECONDS * 1000);
        gone.addEventListener('abort', () => finish([]), { once: true });
        collector = finish;
        deliver();
      });
    },
    answer(id: string, ok: boolean, text: string): void {
      answers.get(id)?.({ ok, text: text.slice(0, 200_000) });
    },
    signOutPhones(): void {
      settings = { ...settings, phones: randomBytes(12).toString('hex') };
      persist();
      start();
    },
    start,
    stop,
    view: () => ({
      settings: { ...settings, token: '', phones: '', hasToken: !!settings.token },
      status,
      canAsk: !!approve,
      activity,
      messages,
      /** Claude is waiting for a message, or was a moment ago. */
      listening: wake !== null || Date.now() - waitedAt < 90_000,
    }),
    /** The owner's message (and optional photo), for Claude to pick up. */
    send(text: string, image?: ImageData): void {
      if (!settings.enabled) throw new ToolError('Switch the connector on in Settings > Claude first.');
      if (!text.trim() && !image) throw new ToolError('Write something or attach a photo first.');
      keep(messages, { id: ++count, time: Date.now(), from: 'you', text: text.slice(0, 20_000), read: false, image });
      wake?.();
    },
    /** An empty token keeps the saved one. */
    save(next: Partial<ConnectorSettings>): void {
      const permission = (value: unknown, old: Permission): Permission => (value === 'off' || value === 'ask' || value === 'allow' ? value : old);
      const url = String(next.url ?? settings.url).trim().replace(/\/+$/, '').replace(/\/mcp$/, '');
      const merged: ConnectorSettings = {
        enabled: next.enabled ?? settings.enabled,
        url,
        token: String(next.token ?? '').trim() || settings.token,
        folders: Array.isArray(next.folders) ? [...new Set(next.folders.map((f) => String(f).trim()).filter(Boolean))] : settings.folders,
        writes: permission(next.writes, settings.writes),
        commands: permission(next.commands, settings.commands),
        remote: typeof next.remote === 'boolean' ? next.remote : settings.remote,
        // Switching remote control off and on again also signs old phones out.
        phones: next.remote === false || !settings.phones ? randomBytes(12).toString('hex') : settings.phones,
      };
      if (merged.remote && (!url || !merged.token)) throw new ToolError('Give the server address and the computer token first.');
      if (url && !/^https:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(url)) throw new ToolError('The address must start with https://');
      if (merged.enabled) {
        if (!url || !merged.token) throw new ToolError('Give the server address and the computer token first.');
        if (!merged.folders.length) throw new ToolError('Add at least one folder to share.');
        merged.folders.forEach(checkFolder);
      }
      // Tell the server at once, so old sign-ins and the last screen do not linger there.
      if (settings.remote && !merged.remote) void post('/agent/bye', {}, AbortSignal.timeout(10_000)).catch(() => {});
      settings = merged;
      shells.clear();
      persist();
      start();
    },
  };
}
