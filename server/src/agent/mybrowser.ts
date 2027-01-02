/**
 * "My browser": the owner's own Chrome or Edge, through the extension in /extension.
 * The extension opens a WebSocket to this computer. Nothing here sees cookies or passwords:
 * the extension sends only a page's title, address, visible text and numbered elements.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { resolveAllowed } from './proxy.js';
import { ToolError } from './workspace.js';

/** Fixed by the "key" in extension/manifest.json, so it is the same on every computer. */
export const EXTENSION_ID = 'jdcfepndcpglhlkafapjhlcbddbaelge';
export const SOCKET_PATH = '/api/mybrowser/ws';

const CODE_MS = 5 * 60_000;
const CODE_TRIES = 5;
const HELLO_MS = 5000;
const PING_MS = 20_000;
const ANSWER_MS = 45_000;
const MAX_PAIRINGS = 4;

export interface SharedTab {
  title: string;
  url: string;
}
export interface Page extends SharedTab {
  text?: string;
  items?: string;
  image?: string;
}
type Command = { cmd: 'info' } | { cmd: 'screenshot' } | { cmd: 'upload'; ref: number; path: string } | { cmd: 'read'; from?: number } | { cmd: 'key'; key: string; ref?: number } | { cmd: 'scroll'; direction: string; amount?: number; ref?: number } | { cmd: 'open'; url: string } | { cmd: 'click'; ref: number } | { cmd: 'type'; ref: number; text: string; submit: boolean };
type Message = { type?: unknown; code?: unknown; token?: unknown; tab?: unknown; id?: unknown; ok?: unknown; page?: unknown; error?: unknown };

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const same = (a: string, b: string) => timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));

export class MyBrowser {
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
  /** The one authenticated connection. */
  private socket: WebSocket | null = null;
  private tab: SharedTab | null = null;
  private server: Server | null = null;
  private pairing: { code: string; expires: number; tries: number } | null = null;
  private nextId = 0;
  private readonly waiting = new Map<number, { done: (page: Page) => void; fail: (error: Error) => void }>();
  private ping: NodeJS.Timeout | null = null;

  /** "enabled" says whether the owner has chosen "My browser". Nothing is accepted otherwise. */
  constructor(private readonly dataDir: string, private readonly enabled: () => boolean, private readonly folder = '') {}

  private tokens(): string[] {
    try {
      const saved = (JSON.parse(readFileSync(join(this.dataDir, 'mybrowser.json'), 'utf8')) as { tokens?: unknown }).tokens;
      return Array.isArray(saved) ? saved.filter((t): t is string => typeof t === 'string') : [];
    } catch {
      return [];
    }
  }

  private save(tokens: string[]): void {
    mkdirSync(this.dataDir, { recursive: true });
    writeFileSync(join(this.dataDir, 'mybrowser.json'), JSON.stringify({ tokens }));
  }

  private port(): number {
    const address = this.server?.address() as AddressInfo | null | undefined;
    return address?.port ?? 0;
  }

  attach(server: Server): void {
    this.server = server;
    server.on('upgrade', (req: IncomingMessage, stream: Duplex, head: Buffer) => {
      stream.on('error', () => stream.destroy());
      const refuse = () => stream.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      if (!this.allowed(req)) return refuse();
      this.sockets.handleUpgrade(req, stream, head, (socket) => this.greet(socket));
    });
  }

  /** This computer only, by name too, and only from our own extension. */
  private allowed(req: IncomingMessage): boolean {
    const from = req.socket.remoteAddress;
    return (
      this.enabled() &&
      req.url === SOCKET_PATH &&
      (from === '127.0.0.1' || from === '::ffff:127.0.0.1' || from === '::1') &&
      req.headers.host === `127.0.0.1:${req.socket.localPort}` &&
      req.headers.origin === `chrome-extension://${EXTENSION_ID}`
    );
  }

  /** The first message must pair or prove it was paired. Anything else closes the connection. */
  private greet(socket: WebSocket): void {
    socket.on('error', () => socket.terminate());
    const timer = setTimeout(() => socket.terminate(), HELLO_MS);
    socket.once('close', () => clearTimeout(timer));
    socket.once('message', (data: RawData) => {
      clearTimeout(timer);
      const message = parse(data);
      if (message?.type === 'pair' && typeof message.code === 'string') return this.pair(socket, message.code);
      if (message?.type === 'auth' && typeof message.token === 'string') {
        const given = hash(message.token);
        if (this.tokens().some((known) => same(known, given))) return this.accept(socket);
        return socket.close(4001, 'Not paired');
      }
      socket.close(4002, 'Not allowed');
    });
  }

  private pair(socket: WebSocket, code: string): void {
    const pairing = this.pairing;
    if (!pairing || Date.now() > pairing.expires) return socket.close(4003, 'No code is waiting');
    if (!same(pairing.code, code)) {
      if (++pairing.tries >= CODE_TRIES) this.pairing = null;
      return socket.close(4003, 'Wrong code');
    }
    this.pairing = null;
    const token = randomBytes(32).toString('base64url');
    // Only a hash is kept, so the file on disk cannot be used to connect.
    this.save([hash(token), ...this.tokens()].slice(0, MAX_PAIRINGS));
    socket.send(JSON.stringify({ type: 'paired', token }));
    socket.close(1000);
  }

  private accept(socket: WebSocket): void {
    // One shared tab at a time: a newer one ends the older share.
    this.drop({ type: 'stop' });
    this.socket = socket;
    socket.on('message', (data: RawData) => {
      if (this.socket !== socket) return;
      const message = parse(data);
      if (message?.type === 'tab') this.tab = sharedTab(message.tab);
      else if (message?.type === 'result' && typeof message.id === 'number') {
        const request = this.waiting.get(message.id);
        if (!request) return;
        this.waiting.delete(message.id);
        const page = message.page as Page | undefined;
        if (message.ok === true && page && typeof page.url === 'string') request.done(page);
        else request.fail(new ToolError(typeof message.error === 'string' ? message.error.slice(0, 300) : 'Your browser could not do that'));
      }
    });
    socket.once('close', () => {
      if (this.socket === socket) this.forget();
    });
    // Traffic in both directions keeps the extension's service worker awake.
    this.ping = setInterval(() => socket.send(JSON.stringify({ type: 'ping' })), PING_MS);
    socket.send(JSON.stringify({ type: 'ready' }));
  }

  private forget(): void {
    if (this.ping) clearInterval(this.ping);
    this.ping = null;
    this.socket = null;
    this.tab = null;
    for (const request of this.waiting.values()) request.fail(new ToolError('Your browser disconnected'));
    this.waiting.clear();
  }

  /** Ends the connection at once. Nothing more from it is read. */
  private drop(last: { type: 'stop' | 'unpaired' }): void {
    const socket = this.socket;
    if (!socket) return;
    this.forget();
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(last));
      socket.close(1000);
    }
  }

  status() {
    if (this.pairing && Date.now() > this.pairing.expires) this.pairing = null;
    return {
      connected: !!this.socket && !!this.tab,
      tab: this.tab,
      paired: this.tokens().length > 0,
      port: this.port(),
      code: this.pairing?.code ?? null,
      folder: this.folder,
    };
  }

  newCode(): void {
    this.pairing = { code: String(randomInt(0, 1_000_000)).padStart(6, '0'), expires: Date.now() + CODE_MS, tries: 0 };
  }

  stop(): void {
    this.pairing = null;
    this.drop({ type: 'stop' });
  }

  unpair(): void {
    this.pairing = null;
    this.save([]);
    this.drop({ type: 'unpaired' });
  }

  close(): void {
    this.forget();
    for (const socket of this.sockets.clients) socket.terminate();
  }

  private request(command: Command): Promise<Page> {
    const socket = this.socket;
    if (!socket || !this.tab) {
      return Promise.reject(new ToolError('"My browser" is not connected. The owner must open the Wolfras AI button in Chrome or Edge on the tab to share, and press "Share this tab".'));
    }
    const id = ++this.nextId;
    return new Promise((done, fail) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        fail(new ToolError('Your browser did not answer in time'));
      }, ANSWER_MS);
      this.waiting.set(id, {
        done: (page) => (clearTimeout(timer), done(page)),
        fail: (error) => (clearTimeout(timer), fail(error)),
      });
      socket.send(JSON.stringify({ type: 'command', id, ...command }));
    });
  }

  /** The address of the shared tab, refused when it is not a public web page. */
  private async checked(): Promise<void> {
    await assertPublic((await this.request({ cmd: 'info' })).url);
  }

  /** The same layout as the built-in browser's read(). The address is checked again, after any redirect. */
  private async format(page: Page): Promise<string> {
    await assertPublic(page.url);
    return `${page.title}\n${page.url}\n\n${String(page.text ?? '').slice(0, 8100)}\n\nElements:\n${page.items || '(none)'}`;
  }

  async read(from = 0): Promise<string> {
    await this.checked();
    return this.format(await this.request({ cmd: 'read', from }));
  }

  async screenshot(): Promise<{ text: string; image: string }> {
    await this.checked();
    const page = await this.request({ cmd: 'screenshot' });
    await assertPublic(page.url);
    if (!page.image?.startsWith('data:image/jpeg;base64,')) throw new ToolError('No picture came back. Reload the extension.');
    return { text: 'Screenshot of ' + page.url + '. The picture follows if the model can see images; otherwise use browser_read.', image: page.image };
  }

  async upload(ref: number, path: string): Promise<string> {
    await this.checked();
    return this.format(await this.request({ cmd: 'upload', ref: Math.trunc(ref), path }));
  }

  async key(key: string, ref?: number): Promise<string> {
    await this.checked();
    return this.format(await this.request({ cmd: 'key', key, ref }));
  }

  async scroll(direction: string, amount?: number, ref?: number): Promise<string> {
    await this.checked();
    return this.format(await this.request({ cmd: 'scroll', direction, amount, ref }));
  }

  async open(url: string): Promise<string> {
    await assertPublic(url);
    return this.format(await this.request({ cmd: 'open', url }));
  }

  async click(ref: number): Promise<string> {
    await this.checked();
    return this.format(await this.request({ cmd: 'click', ref: Math.trunc(ref) }));
  }

  async type(ref: number, text: string, submit: boolean): Promise<string> {
    await this.checked();
    return this.format(await this.request({ cmd: 'type', ref: Math.trunc(ref), text, submit }));
  }
}

export async function assertPublic(address: string): Promise<void> {
  try {
    const url = new URL(address);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('blocked');
    await resolveAllowed(url.hostname);
  } catch {
    throw new ToolError('Only public web pages can be used. Pages on this computer or your home network, and browser pages, are blocked.');
  }
}

function parse(data: RawData): Message | null {
  try {
    const value = JSON.parse(String(data)) as unknown;
    return typeof value === 'object' && value ? (value as Message) : null;
  } catch {
    return null;
  }
}

function sharedTab(value: unknown): SharedTab | null {
  const tab = value as Partial<SharedTab> | null;
  return tab && typeof tab.url === 'string' ? { url: tab.url.slice(0, 2000), title: String(tab.title ?? '').slice(0, 200) } : null;
}
