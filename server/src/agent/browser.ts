/** The browser the agent drives. By default a separate one with its own empty profile; "My browser" is the owner's, through an extension. */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { chromium, type BrowserContext, type Download, type Frame, type Page } from 'playwright-core';
import { MyBrowser } from './mybrowser.js';
import { startProxy } from './proxy.js';
import { ToolError } from './workspace.js';

export interface BrowserOptions {
  dataDir: string;
  headless: boolean;
  /** Empty: use the installed Edge, then Chrome. */
  executable: string;
  /** Where the "My browser" extension is, to show in the setup steps. */
  extensionDir?: string;
  /** Turns a name in the chat's folder into a full path, refusing anything outside it. */
  file: (name: string) => string;
}

const FIELD = 'textarea, input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]), [contenteditable]:not([contenteditable="false"]), [role=textbox]';
const KEYS: Record<string, string> = { ctrl: 'Control', control: 'Control', cmd: 'Meta', meta: 'Meta', shift: 'Shift', alt: 'Alt', esc: 'Escape', escape: 'Escape', enter: 'Enter', tab: 'Tab', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', space: 'Space' };
/** "ctrl+a" becomes "Control+a". */
export const combo = (key: string) => key.split('+').map((k) => KEYS[k.trim().toLowerCase()] ?? k.trim()).join('+');

export type BrowserChoice = 'auto' | 'edge' | 'chrome' | 'mine';
/** What the owner does in the Browser panel. */
export type BrowserInput =
  | { type: 'go'; url: string }
  | { type: 'back' | 'forward' | 'reload' | 'close' | 'clear' | 'pause' | 'resume' | 'pair' | 'stop' | 'unpair' }
  | { type: 'click'; x: number; y: number }
  | { type: 'scroll'; dy: number }
  | { type: 'key'; key: string }
  | { type: 'text'; text: string };

/** Typed in the address bar: an address, or else words to search for. */
export function address(typed: string): string {
  const value = typed.trim();
  if (/^https?:\/\//i.test(value)) return value;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?([/?#]\S*)?$/.test(value)) return `https://${value}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(value)}`;
}

export class AgentBrowser {
  /** The browser that is running, when one is. */
  private running: 'edge' | 'chrome' | null = null;
  private context: Promise<BrowserContext> | null = null;
  private closeProxy = () => {};
  /** The owner has taken over: the AI's browser tools wait until this is lifted. */
  private paused = false;
  private working = 0;
  private lastByAi = 0;
  private history: { url: string; title: string }[] = [];

  readonly mine: MyBrowser;
  /** Which frame each element number of the last reading belongs to. */
  private refs = new Map<number, Frame>();
  private downloads: Download[] = [];
  private script = '';

  constructor(private readonly options: BrowserOptions) {
    this.mine = new MyBrowser(options.dataDir, () => this.choice() === 'mine', options.extensionDir);
  }

  choice(): BrowserChoice {
    try {
      const saved = (JSON.parse(readFileSync(join(this.options.dataDir, 'browser.json'), 'utf8')) as { choice?: unknown }).choice;
      return saved === 'edge' || saved === 'chrome' || saved === 'mine' ? saved : 'auto';
    } catch {
      return 'auto';
    }
  }

  /** Each browser keeps its own sign-ins, so switching never mixes two profiles. */
  async choose(choice: BrowserChoice): Promise<void> {
    if (choice === this.choice()) return;
    this.mine.stop();
    await this.close();
    mkdirSync(this.options.dataDir, { recursive: true });
    writeFileSync(join(this.options.dataDir, 'browser.json'), JSON.stringify({ choice }));
  }

  private async launch(): Promise<BrowserContext> {
    const proxy = await startProxy();
    this.closeProxy = () => void proxy.server.close();
    const common = {
      headless: this.options.headless,
      proxy: { server: proxy.url },
      acceptDownloads: true,
      args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-quic'],
    };
    const wanted = this.choice();
    const attempts = this.options.executable
      ? [{ name: 'chrome' as const, how: { executablePath: this.options.executable } }]
      : ([{ name: 'edge', how: { channel: 'msedge' } }, { name: 'chrome', how: { channel: 'chrome' } }] as const).filter((a) => wanted === 'auto' || a.name === wanted);
    for (const { name, how } of attempts) {
      // Edge keeps the folder earlier versions used.
      const profile = join(this.options.dataDir, name === 'edge' ? 'agent-browser' : 'agent-browser-chrome');
      try {
        const context = await chromium.launchPersistentContext(profile, { ...common, ...how });
        context.on('close', () => ((this.context = null), (this.running = null)));
        this.running = name;
        const watch = (page: Page) => page.on('download', (d) => this.downloads.push(d));
        context.pages().forEach(watch);
        context.on('page', watch);
        return context;
      } catch {
        // Try the next browser.
      }
    }
    this.closeProxy();
    const which = wanted === 'auto' ? 'Edge or Chrome' : wanted === 'edge' ? 'Edge' : 'Chrome';
    throw new ToolError(`Could not start ${which}. Install it, choose another browser, or set BROWSER_PATH in .env.`);
  }

  private async page(): Promise<Page> {
    this.context ??= this.launch().catch((error: unknown) => {
      this.context = null;
      throw error;
    });
    const context = await this.context;
    return context.pages().at(-1) ?? context.newPage();
  }

  /** The page's text plus a numbered list of what can be clicked or typed into, frames included. */
  async read(from = 0): Promise<string> {
    if (this.choice() === 'mine') return this.mine.read(from);
    const page = await this.page();
    await page.waitForLoadState('domcontentloaded');
    // The same function the extension runs, sent as text so the compiler needs no browser types.
    this.script ||= readFileSync(join(this.options.extensionDir!, 'page.js'), 'utf8').replace(/^export /gm, '');
    this.refs.clear();
    let text = '';
    const items: string[] = [];
    for (const frame of page.frames()) {
      const main = frame === page.mainFrame();
      const arg = JSON.stringify({ start: this.refs.size, from: main ? from : 0, frames: false });
      const shot = (await frame.evaluate(`(() => { ${this.script}\nreturn injectedSnapshot(${arg}); })()`).catch(() => null)) as { text: string; items: string; count: number } | null;
      if (!shot) continue;
      for (let i = 0; i < shot.count; i++) this.refs.set(this.refs.size + 1, frame);
      if (main) text = shot.text;
      else if (shot.text.trim()) text += `\n\n[Frame]\n${shot.text.slice(0, 2000)}`;
      if (shot.items) items.push(shot.items);
    }
    const saved = await this.saveDownloads();
    return `${await page.title()}\n${page.url()}\n\n${text}\n\nElements:\n${items.join('\n') || '(none)'}${saved}`;
  }

  /** Done inside the AI's action, so files land in that chat's folder. */
  private async saveDownloads(): Promise<string> {
    let note = '';
    for (const download of this.downloads.splice(0)) {
      const clean = basename(download.suggestedFilename()).replace(/[^\p{L}\p{N} ._-]+/gu, '_').replace(/^\.+/, '') || 'file';
      const ext = extname(clean);
      let name = `downloads/${clean}`;
      for (let i = 2; existsSync(this.options.file(name)); i++) name = `downloads/${clean.slice(0, clean.length - ext.length)} ${i}${ext}`;
      try {
        await download.saveAs(this.options.file(name));
        note += `\nDownloaded: ${name}`;
      } catch (error) {
        note += `\nDownload failed: ${(error as Error).message.split('\n')[0]}`;
      }
    }
    return note;
  }

  /** Gives a page that renders late a moment to finish. Chat sites never go fully quiet, so this is capped. */
  private async settle(): Promise<void> {
    const page = await this.page();
    await page.waitForTimeout(500);
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
  }

  /** Every use of the browser by the AI goes through here, so the panel can show it and stop it. */
  async byAi<T>(action: () => Promise<T>): Promise<T> {
    if (this.paused) throw new ToolError('The owner has taken over the browser. Wait for them to press "Let AI continue".');
    this.working++;
    try {
      const result = await action();
      let seen: { url: string; title: string } | null = null;
      if (this.choice() === 'mine' && typeof result === 'string') {
        // The answer starts with the title and the address.
        const [title = '', url = ''] = result.split('\n');
        seen = { url, title };
      } else {
        const page = (await this.context)?.pages().at(-1);
        if (page) seen = { url: page.url(), title: await page.title().catch(() => '') };
      }
      if (seen?.url && seen.url !== 'about:blank' && this.history[0]?.url !== seen.url) {
        this.history = [seen, ...this.history].slice(0, 20);
      }
      return result;
    } finally {
      this.working--;
      this.lastByAi = Date.now();
    }
  }

  async open(url: string): Promise<string> {
    if (!/^https?:\/\//i.test(url)) throw new ToolError('Only http and https URLs can be opened');
    if (this.choice() === 'mine') return this.mine.open(url);
    const page = await this.page();
    // A link that is a file starts a download, which Playwright reports as a failed load.
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch((error: Error) => {
      if (!/Download is starting/.test(error.message)) throw error;
    });
    await this.settle();
    return this.read();
  }

  private async element(ref: number) {
    const target = this.refs.get(Math.trunc(ref))?.locator(`[data-wolf="${Math.trunc(ref)}"]`);
    if (!target || !(await target.count())) throw new ToolError('No element with that number. Read the page again.');
    return target.first();
  }

  async click(ref: number): Promise<string> {
    if (this.choice() === 'mine') return this.mine.click(ref);
    await (await this.element(ref)).click({ timeout: 8000 });
    await this.settle();
    return this.read();
  }

  async type(ref: number, text: string, submit: boolean): Promise<string> {
    if (this.choice() === 'mine') return this.mine.type(ref, text, submit);
    const target = await this.element(ref);
    const page = await this.page();
    await target.click({ timeout: 8000 });
    // Empties the field, and refuses anything that cannot be typed into.
    await target.fill('', { timeout: 8000 });
    // Real key presses, which React and Vue notice. Very long text goes in a line at a time.
    for (const [i, line] of text.replaceAll('\r\n', '\n').split('\n').entries()) {
      if (i) await page.keyboard.press('Shift+Enter');
      if (text.length > 600) await page.keyboard.insertText(line);
      else await page.keyboard.type(line, { delay: 20 });
    }
    if (submit) await page.keyboard.press('Enter');
    await this.settle();
    return this.read();
  }

  async key(key: string, ref?: number): Promise<string> {
    if (this.choice() === 'mine') return this.mine.key(combo(key), ref);
    if (ref) await (await this.element(ref)).focus({ timeout: 8000 });
    await (await this.page()).keyboard.press(combo(key));
    await this.settle();
    return this.read();
  }

  async scroll(direction: string, amount?: number, ref?: number): Promise<string> {
    if (direction !== 'up' && direction !== 'down') throw new ToolError('"direction" is "up" or "down"');
    const screens = Math.min(Math.max(amount || 0.8, 0.1), 20);
    if (this.choice() === 'mine') return this.mine.scroll(direction, screens, ref);
    const page = await this.page();
    const size = page.viewportSize() ?? { width: 1280, height: 720 };
    // The wheel scrolls whatever is under the pointer, including a box inside the page.
    if (ref) await (await this.element(ref)).hover({ timeout: 8000 });
    else await page.mouse.move(size.width / 2, size.height / 2);
    await page.mouse.wheel(0, (direction === 'up' ? -1 : 1) * screens * size.height);
    await this.settle();
    return this.read();
  }

  /** Waits for some text, or with none for a text field. */
  async wait(text: string, seconds?: number): Promise<string> {
    const end = Date.now() + Math.min(Math.max(seconds || 15, 1), 40) * 1000;
    const mine = this.choice() === 'mine';
    for (;;) {
      let found = false;
      if (mine) {
        const page = await this.mine.read();
        found = text ? page.includes(text) : /^\[\d+\] (textarea|\S+:editable|\S+:textbox|input:(text|search|email))/m.test(page);
      } else {
        for (const frame of (await this.page()).frames()) {
          const target = text ? frame.getByText(text) : frame.locator(FIELD);
          found ||= await target.filter({ visible: true }).count().then((n) => n > 0, () => false);
        }
      }
      if (found) return this.read();
      if (Date.now() > end) return `Not found before the time ran out.\n\n${await this.read()}`;
      await new Promise((done) => setTimeout(done, 500));
    }
  }

  async screenshot(): Promise<{ text: string; image: string }> {
    if (this.choice() === 'mine') return this.mine.screenshot();
    const page = await this.page();
    const image = await page.screenshot({ type: 'jpeg', quality: 60, scale: 'css', timeout: 10_000 });
    return { text: `Screenshot of ${page.url()}. The picture follows if the model can see images; otherwise use browser_read.`, image: `data:image/jpeg;base64,${image.toString('base64')}` };
  }

  async upload(ref: number, path: string): Promise<string> {
    const file = this.options.file(path);
    if (!existsSync(file)) throw new ToolError('No such file in this chat\'s folder');
    if (this.choice() === 'mine') return this.mine.upload(ref, file);
    const target = await this.element(ref);
    const page = await this.page();
    if (await target.evaluate('(el) => el.tagName === "INPUT" && el.type === "file"')) await target.setInputFiles(file);
    else {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), target.click({ timeout: 8000 })]);
      await chooser.setFiles(file);
    }
    await this.settle();
    return this.read();
  }

  /** A picture of the page for the panel. Never starts the browser by itself. */
  async view() {
    const choice = this.choice();
    const ai = { paused: this.paused, active: this.working > 0 || Date.now() - this.lastByAi < 8000, history: this.history };
    // No picture of the owner's own tab: they can see it themselves.
    if (choice === 'mine') return { open: false as const, choice, ...ai, mine: this.mine.status() };
    const context = await this.context?.catch(() => null);
    const page = context?.pages().at(-1);
    if (!page) return { open: false as const, choice, ...ai };
    const image = await page.screenshot({ type: 'jpeg', quality: 60, timeout: 5000 }).catch(() => null);
    const size = page.viewportSize() ?? { width: 1280, height: 720 };
    return { open: true as const, choice, ...ai, running: this.running, url: page.url(), title: await page.title().catch(() => ''), ...size, image: image?.toString('base64') ?? null };
  }

  async input(action: BrowserInput): Promise<void> {
    if (action.type === 'close') return this.close();
    if (action.type === 'pair') return this.mine.newCode();
    if (action.type === 'stop') return this.mine.stop();
    if (action.type === 'unpair') return this.mine.unpair();
    if (action.type === 'pause' || action.type === 'resume') {
      this.paused = action.type === 'pause';
      return;
    }
    if (action.type === 'clear') return this.clearData();
    if (this.choice() === 'mine') throw new ToolError('Use your own browser tab for that.');
    const page = await this.page();
    const wait = { waitUntil: 'domcontentloaded' as const, timeout: 30_000 };
    if (action.type === 'go') await page.goto(address(action.url), wait);
    else if (action.type === 'back') await page.goBack(wait);
    else if (action.type === 'forward') await page.goForward(wait);
    else if (action.type === 'reload') await page.reload(wait);
    else if (action.type === 'click') await page.mouse.click(action.x, action.y);
    else if (action.type === 'scroll') await page.mouse.wheel(0, action.dy);
    else if (action.type === 'key') await page.keyboard.press(action.key);
    else if (action.type === 'text') await page.keyboard.insertText(action.text);
  }

  /** Removes the saved sign-ins and history of this app's own browsers. The owner's Edge and Chrome are elsewhere. */
  private async clearData(): Promise<void> {
    await this.close();
    for (const folder of ['agent-browser', 'agent-browser-chrome']) {
      rmSync(join(this.options.dataDir, folder), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
    this.history = [];
  }

  /** Closes the browser (so its files are not mid-write) and zips its saved sign-ins. */
  async exportData(): Promise<Buffer> {
    await this.close();
    const { zip } = await import('../zip.js');
    const entries: { name: string; data: Buffer }[] = [];
    const walk = (dir: string, prefix: string) => {
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        return;
      }
      for (const name of names) {
        // Chromium's own lock files would only confuse a restore; everything else is kept.
        if (/^(lockfile|SingletonLock|SingletonSocket|SingletonCookie)$/.test(name)) continue;
        const path = join(dir, name);
        const info = statSync(path);
        if (info.isDirectory()) walk(path, `${prefix}${name}/`);
        else if (info.isFile() && info.size < 64 * 1024 * 1024) entries.push({ name: `${prefix}${name}`, data: readFileSync(path) });
      }
    };
    for (const folder of ['agent-browser', 'agent-browser-chrome']) walk(join(this.options.dataDir, folder), `${folder}/`);
    return zip(entries);
  }

  async close(): Promise<void> {
    const context = await this.context?.catch(() => null);
    this.context = null;
    this.running = null;
    await context?.close();
    this.closeProxy();
  }
}
