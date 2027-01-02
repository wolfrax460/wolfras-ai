import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { EXTENSION_ID, MyBrowser, SOCKET_PATH, assertPublic } from '../src/agent/mybrowser.js';

const ORIGIN = `chrome-extension://${EXTENSION_ID}`;
let dir: string;
let server: Server;
let mine: MyBrowser;
let enabled: boolean;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mybrowser-'));
  enabled = true;
  server = createServer();
  mine = new MyBrowser(dir, () => enabled);
  mine.attach(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
});
afterEach(async () => {
  mine.close();
  await new Promise((done) => server.close(done));
  rmSync(dir, { recursive: true, force: true });
});

const port = () => mine.status().port;
const socket = (headers: Record<string, string> = {}, path = SOCKET_PATH) =>
  new WebSocket(`ws://127.0.0.1:${port()}${path}`, { headers: { origin: ORIGIN, ...headers } });
const opened = (ws: WebSocket) => new Promise<boolean>((done) => (ws.once('open', () => done(true)), ws.once('error', () => done(false))));
const closed = (ws: WebSocket) => new Promise<number>((done) => ws.once('close', (code) => done(code)));
const next = (ws: WebSocket) => new Promise<any>((done) => ws.once('message', (data) => done(JSON.parse(String(data)))));
const send = (ws: WebSocket, message: object) => ws.send(JSON.stringify(message));

async function pair(): Promise<string> {
  mine.newCode();
  const ws = socket();
  await opened(ws);
  const answer = next(ws);
  send(ws, { type: 'pair', code: mine.status().code });
  return (await answer).token as string;
}

async function connect(token: string): Promise<WebSocket> {
  const ws = socket();
  await opened(ws);
  const ready = next(ws);
  send(ws, { type: 'auth', token });
  expect((await ready).type).toBe('ready');
  send(ws, { type: 'tab', tab: { title: 'Example', url: 'https://93.184.216.34/' } });
  while (!mine.status().connected) await new Promise((done) => setTimeout(done, 5));
  return ws;
}

describe('pairing', () => {
  it('gives a token for the code, once, and keeps only its hash', async () => {
    mine.newCode();
    const code = mine.status().code!;
    expect(code).toMatch(/^\d{6}$/);
    const token = await pair();
    expect(token.length).toBeGreaterThan(30);
    expect(mine.status()).toMatchObject({ paired: true, code: null, connected: false });
    expect(readFileSync(join(dir, 'mybrowser.json'), 'utf8')).not.toContain(token);
    const again = socket();
    await opened(again);
    send(again, { type: 'pair', code });
    expect(await closed(again)).toBe(4003);
  });

  it('drops the code after five wrong tries', async () => {
    mine.newCode();
    const code = mine.status().code!;
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      const ws = socket();
      await opened(ws);
      send(ws, { type: 'pair', code: wrong });
      expect(await closed(ws)).toBe(4003);
    }
    expect(mine.status()).toMatchObject({ code: null, paired: false });
  });
});

describe('rejected connections', () => {
  it('refuses a wrong origin, host, path, or when "My browser" is not chosen', async () => {
    expect(await opened(socket({ origin: 'https://example.com' }))).toBe(false);
    expect(await opened(socket({ origin: `chrome-extension://${'a'.repeat(32)}` }))).toBe(false);
    expect(await opened(socket({ host: `localhost:${port()}` }))).toBe(false);
    expect(await opened(socket({ host: 'evil.example' }))).toBe(false);
    expect(await opened(socket({}, '/other'))).toBe(false);
    enabled = false;
    expect(await opened(socket())).toBe(false);
  });

  it('needs the token on every connection, whatever the origin', async () => {
    await pair();
    for (const [message, code] of [[{ type: 'auth', token: 'guess' }, 4001], [{ type: 'tab', tab: { url: 'https://x.y/' } }, 4002]] as const) {
      const ws = socket();
      await opened(ws);
      send(ws, message);
      expect(await closed(ws)).toBe(code);
    }
    expect(mine.status().connected).toBe(false);
  });

  it('blocks pages on this computer and the home network', async () => {
    for (const url of ['http://127.0.0.1:3000/', 'http://localhost/', 'http://192.168.1.1/', 'http://[::1]/', 'file:///c:/x']) {
      await expect(assertPublic(url)).rejects.toThrow(/public web pages/);
    }
  });

  it('withholds a page that ended on a blocked address', async () => {
    const ws = await connect(await pair());
    ws.on('message', (data) => {
      const { id, cmd } = JSON.parse(String(data));
      const url = cmd === 'info' ? 'https://93.184.216.34/' : 'http://192.168.1.1/';
      send(ws, { type: 'result', id, ok: true, page: { title: 'Router', url, text: 'secret', items: '' } });
    });
    await expect(mine.read()).rejects.toThrow(/public web pages/);
  });
});

describe('stop', () => {
  it('disconnects at once, fails what was running, and tells the extension', async () => {
    const token = await pair();
    const ws = await connect(token);
    const seen: string[] = [];
    ws.on('message', (data) => seen.push(JSON.parse(String(data)).type));
    const gone = closed(ws);
    const running = mine.read();
    const failed = expect(running).rejects.toThrow(/disconnected/);
    mine.stop();
    expect(mine.status()).toMatchObject({ connected: false, tab: null, paired: true });
    await failed;
    await gone;
    expect(seen).toContain('stop');
    await expect(mine.read()).rejects.toThrow(/not connected/);
  });

  it('forgets the token when the pairing is removed', async () => {
    const token = await pair();
    await connect(token);
    mine.unpair();
    expect(mine.status()).toMatchObject({ paired: false, connected: false });
    const ws = socket();
    await opened(ws);
    send(ws, { type: 'auth', token });
    expect(await closed(ws)).toBe(4001);
  });
});
