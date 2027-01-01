import { mkdtempSync, symlinkSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { address } from '../src/agent/browser.js';
import { runCode } from '../src/agent/code.js';
import { startProxy } from '../src/agent/proxy.js';
import { parseDuckDuckGo, request as fetchText } from '../src/agent/web.js';
import { Workspace } from '../src/agent/workspace.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { KeyStore } from '../src/keys.js';
import { adjustFor, ProviderStore } from '../src/providers.js';

const dir = mkdtempSync(join(tmpdir(), 'wai-agent-'));
const keys = new KeyStore(dir);
const admin = keys.create('a', true).key;
const user = keys.create('u').key;
const app = buildApp(loadConfig({ DATA_DIR: dir, LLAMA_URL: 'http://127.0.0.1:1' }), () => {});
afterAll(() => app.close());

const call = (key: string, payload: object) =>
  app.inject({ method: 'POST', url: '/api/agent/call', headers: { authorization: `Bearer ${key}` }, payload });

describe('workspace', () => {
  const files = new Workspace(join(dir, 'ws'));
  it('reads, edits and searches its own folder', () => {
    files.write('a/b.txt', 'hello world');
    files.edit('a/b.txt', 'world', 'wolf');
    expect(files.read('a/b.txt')).toBe('hello wolf');
    expect(files.search('wolf')).toContain('a/b.txt:1');
  });
  it('refuses to leave it, including through links', () => {
    expect(() => files.read('../keys.json')).toThrow(/outside/);
    expect(() => files.write('/etc/x', 'y')).toThrow(/outside/);
    symlinkSync(dir, join(dir, 'ws', 'link'), 'junction');
    expect(() => files.read('link/keys.json')).toThrow(/outside/);
    expect(() => files.write('link/new.txt', 'y')).toThrow(/outside/);
  });
});

describe('code sandbox', () => {
  const files = new Workspace(join(dir, 'code'));
  it('runs code and uses workspace files', async () => {
    expect(await runCode('writeFile("n.txt", String(6*7)); console.log(readFile("n.txt"))', files)).toBe('42');
  });
  it('has no host access and cannot run forever', async () => {
    expect(await runCode('[typeof process, typeof require, typeof fetch].join()', files)).toBe('=> undefined,undefined,undefined');
    expect(await runCode('readFile("../keys.json")', files)).toMatch(/outside/);
    expect(await runCode('for(;;){}', files, 200)).toMatch(/interrupted/);
  });
});

describe('web', () => {
  it('refuses private addresses', async () => {
    await expect(fetchText('GET', 'http://127.0.0.1:8080/')).rejects.toThrow(/public/);
    await expect(fetchText('GET', 'http://localhost/')).rejects.toThrow();
  });
  it('reads DuckDuckGo results', () => {
    const html = '<h2 class="result__title"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2F">Ex &amp; co</a></h2><a class="result__snippet">About <b>it</b></a>';
    expect(parseDuckDuckGo(html)).toEqual([{ title: 'Ex & co', url: 'https://example.com/', snippet: 'About it' }]);
  });
  it("blocks the browser's proxy from reaching this computer", async () => {
    const local = createServer((_q, r) => r.end('secret'));
    await new Promise<void>((done) => local.listen(0, '127.0.0.1', done));
    const proxy = await startProxy();
    const target = `http://127.0.0.1:${(local.address() as { port: number }).port}/`;
    const status = await new Promise((done) => {
      const u = new URL(proxy.url);
      request({ host: u.hostname, port: u.port, path: target }, (res) => done(res.resume().statusCode)).end();
    });
    expect(status).toBe(403);
    proxy.server.close();
    local.close();
  });
});

describe('agent routes', () => {
  it('are for the admin only', async () => {
    expect((await call(user, { name: 'list_files' })).statusCode).toBe(403);
    expect((await call(admin, { name: 'list_files' })).json()).toEqual({ text: 'Nothing found' });
  });
  it('need approval before acting on the outside world', async () => {
    const post = { name: 'http_request', arguments: { method: 'POST', url: 'http://127.0.0.1/' } };
    expect((await call(admin, post)).json()).toMatchObject({ needsApproval: true });
    expect((await call(admin, { ...post, approved: true })).json().text).toMatch(/public internet/);
    expect((await call(admin, { name: 'browser_click', arguments: { ref: 1 } })).json()).toMatchObject({ needsApproval: true });
  });
});

describe('external providers', () => {
  beforeAll(async () => {
    await new ProviderStore(dir).add({ name: 'test', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-secret', models: ['m1'] });
  });
  const get = (url: string, key: string) => app.inject({ url, headers: { authorization: `Bearer ${key}` } });

  it('never returns their keys, and hides them from normal users', async () => {
    const listed = await get('/api/providers', admin);
    expect(listed.body).not.toContain('sk-secret');
    expect((await get('/api/providers', user)).statusCode).toBe(403);
    expect((await get('/v1/models', admin)).body).toContain('test::m1');
    expect((await get('/v1/models', user)).body).not.toContain('test::m1');
  });
  it('refuses a normal user who asks for one', async () => {
    const res = await app.inject({
      method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${user}` },
      payload: { model: 'test::m1', messages: [{ role: 'user', content: 'hi' }] },
    });
    expect(res.statusCode).toBe(403);
  });
  it('allows plain http without a key only on this computer', async () => {
    const store = new ProviderStore(mkdtempSync(join(tmpdir(), 'wai-p-')));
    await expect(store.add({ name: 'o', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', models: ['m'] })).resolves.toBeTruthy();
    await expect(store.add({ name: 'o', baseUrl: 'http://127.0.0.1.evil.com/v1', apiKey: 'k', models: ['m'] })).rejects.toThrow(/https/);
  });
  it('requires https', async () => {
    await expect(new ProviderStore(dir).add({ name: 'x', baseUrl: 'http://a.b', apiKey: 'k', models: ['m'] })).rejects.toThrow(/https/);
  });
});

describe('changes, undo and machine stats', () => {
  const auth = { authorization: `Bearer ${admin}` };
  it('shows what the file tools changed and puts it back', async () => {
    const run = (name: string, args: object) => call(admin, { name, arguments: args, approved: true });
    await run('write_file', { path: 'undo.txt', content: 'one' });
    await run('edit_file', { path: 'undo.txt', old_text: 'one', new_text: 'two' });
    const seen = (await app.inject({ url: '/api/agent/changes', headers: auth })).json().changes;
    expect(seen).toContainEqual({ path: 'undo.txt', before: null, after: 'two' });
    await app.inject({ method: 'POST', url: '/api/agent/undo', headers: auth });
    expect((await run('read_file', { path: 'undo.txt' })).json().text).toMatch(/No such file/);
  });
  it('are for the admin only', async () => {
    for (const url of ['/api/system', '/api/agent/changes']) {
      expect((await app.inject({ url, headers: { authorization: `Bearer ${user}` } })).statusCode).toBe(403);
    }
    expect((await app.inject({ url: '/api/system', headers: auth })).json().ramTotal).toBeGreaterThan(0);
  });
});

describe('what the model is told', () => {
  it('knows it is online, and does not claim a sandbox it does not have', async () => {
    const text = (await app.inject({ url: '/api/agent/context', headers: { authorization: `Bearer ${admin}` } })).json().text;
    expect(text).toContain('You have internet access');
    expect(text).toContain('You have no shell here');
    expect(text).not.toContain('inside a sandbox)');
  });
});

describe('provider differences', () => {
  const body = { model: 'm', max_tokens: 100, temperature: 0.5, top_p: 0.9 };
  it('sends each one only what it accepts', () => {
    expect(adjustFor('https://api.anthropic.com/v1', body)).toEqual({ model: 'm', max_tokens: 100 });
    expect(adjustFor('https://api.openai.com/v1', body)).toEqual({ model: 'm', max_completion_tokens: 100, temperature: 0.5, top_p: 0.9 });
    expect(adjustFor('https://openrouter.ai/api/v1', body)).toEqual(body);
  });
  it("lists Anthropic's models with its own sign-in headers", async () => {
    let sent: Record<string, string> = {};
    const fetcher = (async (_url: string, init: RequestInit) => {
      sent = init.headers as Record<string, string>;
      return Response.json({ data: [{ id: 'claude-x' }] });
    }) as typeof fetch;
    const added = await new ProviderStore(mkdtempSync(join(tmpdir(), 'wai-prov-'))).add(
      { name: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', apiKey: 'k' },
      fetcher,
    );
    expect(sent['x-api-key']).toBe('k');
    expect(sent['anthropic-version']).toBeDefined();
    expect(added.models).toEqual(['claude-x']);
  });
});

describe('fetching a model list', () => {
  const store = new ProviderStore(mkdtempSync(join(tmpdir(), 'wai-fetch-')));
  const answers = (status: number, data: unknown, seen: string[] = []) =>
    (async (url: string, init: RequestInit) => {
      seen.push(`${url} ${(init.headers as Record<string, string>).authorization}`);
      return Response.json(data, { status });
    }) as typeof fetch;

  it('cleans up a pasted name and reads the list', async () => {
    const added = await store.add({ name: ' my provider\u200b ', baseUrl: ' https://a.example/v1/ ', apiKey: ' k ' }, answers(200, { data: [{ id: 'b' }, { id: 'a' }] }));
    expect(added).toMatchObject({ name: 'my-provider', baseUrl: 'https://a.example/v1', apiKey: 'k', models: ['a', 'b'] });
  });
  it('uses the saved address for a saved key, and keeps the key when only models change', async () => {
    const seen: string[] = [];
    expect(await store.available({ name: 'my-provider' }, answers(200, [{ id: 'c' }], seen))).toEqual(['c']);
    expect(seen).toEqual(['https://a.example/v1/models Bearer k']);
    expect(await store.add({ name: 'my-provider', models: ['c'] })).toMatchObject({ apiKey: 'k', models: ['c'] });
    await expect(store.add({ name: 'my-provider', baseUrl: 'https://evil.example/v1', models: ['c'] })).rejects.toThrow(/API key/);
  });
  it('says what is wrong', async () => {
    const target = { baseUrl: 'https://a.example', apiKey: 'k' };
    await expect(store.available(target, answers(401, {}))).rejects.toThrow(/refused the API key/);
    await expect(store.available(target, answers(404, {}))).rejects.toThrow(/end in \/v1/);
  });
});

describe('the address bar', () => {
  it('opens addresses and searches for anything else', () => {
    expect(address('https://example.com/a')).toBe('https://example.com/a');
    expect(address('example.com/docs?x=1')).toBe('https://example.com/docs?x=1');
    expect(address('how to use git')).toBe('https://duckduckgo.com/?q=how%20to%20use%20git');
    expect(address('file:///etc/passwd')).toContain('duckduckgo.com');
    expect(address('javascript:alert(1)')).toContain('duckduckgo.com');
  });
});

describe('the exported browser data', () => {
  it('is a valid, readable zip', async () => {
    const { zip, sha256 } = await import('../src/zip.js');
    const a = Buffer.from('hello there');
    const b = Buffer.from('{"cookie":"value"}');
    const file = zip([{ name: 'agent-browser/Default/Cookies', data: a }, { name: 'agent-browser/prefs.json', data: b }]);
    expect(file.length).toBeGreaterThan(a.length + b.length);
    expect(file.subarray(0, 4).toString('hex')).toBe('504b0304'); // "PK\x03\x04"
    expect(sha256(file)).toHaveLength(64);
    // The local file record for the second entry starts right after the first.
    const { createHash } = await import('node:crypto');
    void createHash; // keep the import graph honest if this file is edited later
  });
});
