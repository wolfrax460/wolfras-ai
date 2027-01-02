/** The browser the agent drives. By default a separate one with its own empty profile; "My browser" is the owner's, through an extension. */
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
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
}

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
      acceptDownloads: false,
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

  /** The page's text plus a numbered list of what can be clicked or typed into. */
  async read(): Promise<string> {
    if (this.choice() === 'mine') return this.mine.read();
    const page = await this.page();
    await page.waitForLoadState('domcontentloaded');
    // A string, so the server's compiler does not need browser types.
    const snapshot = (await page.evaluate(`(() => {
      const found = [...document.querySelectorAll('a[href],button,input,textarea,select,[role=button],[role=link]')]
        .filter((el) => el.getClientRects().length && el.type !== 'hidden').slice(0, 60);
      document.querySelectorAll('[data-wolf]').forEach((el) => el.removeAttribute('data-wolf'));
      const items = found.map((el, i) => {
        el.setAttribute('data-wolf', String(i + 1));
        const label = el.getAttribute('aria-label') || el.innerText || el.placeholder || el.name || el.value || '';
        return '[' + (i + 1) + '] ' + el.tagName.toLowerCase() + (el.type ? ':' + el.type : '') + ' ' + String(label).trim().replace(/\\s+/g, ' ').slice(0, 80);
      });
      return { text: (document.body?.innerText || '').slice(0, 4000), items: items.join('\\n') };
    })()`)) as { text: string; items: string };
    return `${await page.title()}\n${page.url()}\n\n${snapshot.text}\n\nElements:\n${snapshot.items || '(none)'}`;
  }

  /** Every use of the browser by the AI goes through here, so the panel can show it and stop it. */
  async byAi(action: () => Promise<string>): Promise<string> {
    if (this.paused) throw new ToolError('The owner has taken over the browser. Wait for them to press "Let AI continue".');
    this.working++;
    try {
      const result = await action();
      let seen: { url: string; title: string } | null = null;
      if (this.choice() === 'mine') {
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
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    return this.read();
  }

  private async element(ref: number) {
    const target = (await this.page()).locator(`[data-wolf="${Math.trunc(ref)}"]`);
    if (!(await target.count())) throw new ToolError('No element with that number. Read the page again.');
    return target.first();
  }

  async click(ref: number): Promise<string> {
    if (this.choice() === 'mine') return this.mine.click(ref);
    await (await this.element(ref)).click({ timeout: 8000 });
    await (await this.page()).waitForTimeout(700);
    return this.read();
  }

  async type(ref: number, text: string, submit: boolean): Promise<string> {
    if (this.choice() === 'mine') return this.mine.type(ref, text, submit);
    const target = await this.element(ref);
    await target.fill(text, { timeout: 8000 });
    if (submit) await target.press('Enter');
    await (await this.page()).waitForTimeout(700);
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
