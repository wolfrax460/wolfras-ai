/** A separate browser the agent drives: its own empty profile, never the user's logins. */
import { join } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { startProxy } from './proxy.js';
import { ToolError } from './workspace.js';

export interface BrowserOptions {
  dataDir: string;
  headless: boolean;
  /** Empty: use the installed Edge, then Chrome. */
  executable: string;
}

export class AgentBrowser {
  private context: Promise<BrowserContext> | null = null;
  private closeProxy = () => {};

  constructor(private readonly options: BrowserOptions) {}

  private async launch(): Promise<BrowserContext> {
    const proxy = await startProxy();
    this.closeProxy = () => void proxy.server.close();
    const common = {
      headless: this.options.headless,
      proxy: { server: proxy.url },
      acceptDownloads: false,
      args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-quic'],
    };
    const profile = join(this.options.dataDir, 'agent-browser');
    const attempts = this.options.executable
      ? [{ executablePath: this.options.executable }]
      : [{ channel: 'msedge' }, { channel: 'chrome' }];
    for (const attempt of attempts) {
      try {
        const context = await chromium.launchPersistentContext(profile, { ...common, ...attempt });
        context.on('close', () => (this.context = null));
        return context;
      } catch {
        // Try the next browser.
      }
    }
    this.closeProxy();
    throw new ToolError('No browser found. Install Edge or Chrome, or set BROWSER_PATH in .env.');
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

  async open(url: string): Promise<string> {
    if (!/^https?:\/\//i.test(url)) throw new ToolError('Only http and https URLs can be opened');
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
    await (await this.element(ref)).click({ timeout: 8000 });
    await (await this.page()).waitForTimeout(700);
    return this.read();
  }

  async type(ref: number, text: string, submit: boolean): Promise<string> {
    const target = await this.element(ref);
    await target.fill(text, { timeout: 8000 });
    if (submit) await target.press('Enter');
    await (await this.page()).waitForTimeout(700);
    return this.read();
  }

  async close(): Promise<void> {
    const context = await this.context?.catch(() => null);
    this.context = null;
    await context?.close();
    this.closeProxy();
  }
}
