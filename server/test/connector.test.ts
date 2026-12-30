/** The whole path: the official MCP client → the hosted relay → this computer's connector. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo, Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error: plain JavaScript, so it can be hosted without a build step.
import { createRelay } from '../../connector/relay.mjs';
import { loadConfig } from '../src/config.js';
import { createConnector } from '../src/connector.js';

const password = 'correct horse battery';
const agentToken = 'a'.repeat(64);
const redirect = 'https://claude.ai/api/mcp/auth_callback';
const base = mkdtempSync(join(tmpdir(), 'wai-conn-'));
const shared = join(base, 'project');
const app = join(base, 'app');
mkdirSync(shared);
mkdirSync(app);
writeFileSync(join(shared, 'hello.txt'), 'hello from my computer');

let relay: Server;
let url = '';
let allow = true;
const asked: string[] = [];
let connector: ReturnType<typeof createConnector>;
let client: Client;
let saved: any = {};

beforeAll(async () => {
  relay = createRelay({ publicUrl: 'http://localhost:1', password, agentToken, pollSeconds: 2 });
  await new Promise<void>((done) => relay.listen(0, 'localhost', done));
  const port = (relay.address() as AddressInfo).port;
  relay.close();
  url = `http://localhost:${port}`;
  relay = createRelay({ publicUrl: url, password, agentToken, pollSeconds: 2 });
  await new Promise<void>((done) => relay.listen(port, 'localhost', done));
  const config = { ...loadConfig(), rootDir: app, dataDir: join(app, 'data'), workspaceDir: join(app, 'data', 'workspace'), commandTimeoutSeconds: 20 };
  connector = createConnector(config, async (title) => (asked.push(title), allow), 3);
});

afterAll(async () => {
  connector.stop();
  await client?.close();
  relay.closeAllConnections();
  relay.close();
});

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  return { text: result.content[0]!.text, error: !!result.isError };
};

describe('Claude connector', () => {
  it('refuses strangers', async () => {
    const stranger = await fetch(`${url}/mcp`, { method: 'POST', body: '{}' });
    expect(stranger.status).toBe(401);
    expect(stranger.headers.get('www-authenticate')).toContain('oauth-protected-resource');
    expect((await fetch(`${url}/agent/poll`, { method: 'POST', body: '{}', headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
    const elsewhere = await fetch(`${url}/register`, { method: 'POST', body: JSON.stringify({ redirect_uris: ['https://evil.example/cb'] }) });
    expect(elsewhere.status).toBe(400);
  });

  it('will not share the app itself or a whole drive', () => {
    const settings = { enabled: true, url, token: agentToken, writes: 'ask' as const, commands: 'ask' as const };
    expect(() => connector.save({ ...settings, folders: [app] })).toThrow(/keys/);
    expect(() => connector.save({ ...settings, folders: [base] })).toThrow(/keys/);
    expect(() => connector.save({ ...settings, folders: ['/'] })).toThrow(/whole drive/);
    connector.save({ ...settings, folders: [shared] });
  });

  it('signs in the way Claude does: discovery, registration, password, PKCE', async () => {
    let authorize: URL | null = null;
    let verifier = '';
    const provider: OAuthClientProvider = {
      redirectUrl: redirect,
      clientMetadata: { client_name: 'Claude', redirect_uris: [redirect] },
      clientInformation: () => saved.client,
      saveClientInformation: (c) => void (saved.client = c),
      tokens: () => saved.tokens,
      saveTokens: (t) => void (saved.tokens = t),
      redirectToAuthorization: (u) => void (authorize = u),
      saveCodeVerifier: (v) => void (verifier = v),
      codeVerifier: () => verifier,
    };
    const first = new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { authProvider: provider });
    await expect(new Client({ name: 'claude', version: '1' }).connect(first)).rejects.toThrow(UnauthorizedError);
    expect(await (await fetch(authorize!)).text()).toContain('Connector password');
    const form = new URLSearchParams(authorize!.searchParams);
    const submit = (given: string) => {
      form.set('password', given);
      return fetch(`${url}/authorize`, { method: 'POST', body: form, redirect: 'manual' });
    };
    expect((await submit('wrong password!!')).status).toBe(401);
    const ok = await submit(password);
    expect(ok.status).toBe(302);
    const code = new URL(ok.headers.get('location')!).searchParams.get('code')!;
    await first.finishAuth(code);
    client = new Client({ name: 'claude', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { authProvider: provider }));
    expect((await client.listTools()).tools.map((t) => t.name)).toContain('write_file');
  });

  it('reads, writes, edits and runs commands in the shared folder', async () => {
    for (let i = 0; i < 100 && connector.view().status !== 'Connected'; i++) await new Promise((r) => setTimeout(r, 100));
    expect((await call('list_folders')).text).toContain(shared);
    expect((await call('read_file', { folder: shared, path: 'hello.txt' })).text).toBe('hello from my computer');
    expect(asked).toEqual([]);
    expect((await call('write_file', { folder: shared, path: 'src/a.js', content: 'const a = 1;\n' })).error).toBe(false);
    expect((await call('edit_file', { folder: shared, path: 'src/a.js', old_text: '1', new_text: '2' })).error).toBe(false);
    expect(readFileSync(join(shared, 'src/a.js'), 'utf8')).toBe('const a = 2;\n');
    expect((await call('run_command', { folder: shared, command: 'cat src/a.js' })).text).toContain('const a = 2;');
    expect(asked).toHaveLength(3);
    const last = connector.view().activity.find((a) => a.tool === 'edit_file')!;
    expect(last.change).toEqual({ before: 'const a = 1;\n', after: 'const a = 2;\n' });
    expect(connector.view().settings.token).toBe('');
  }, 30_000);

  it('does nothing when the owner says no, and stays inside the folder', async () => {
    allow = false;
    expect((await call('write_file', { folder: shared, path: 'no.txt', content: 'x' })).text).toMatch(/did not allow/);
    expect(existsSync(join(shared, 'no.txt'))).toBe(false);
    expect((await call('read_file', { folder: shared, path: '../app/data/connector.json' })).text).toMatch(/outside/);
    expect((await call('read_file', { folder: app, path: 'data/connector.json' })).text).toMatch(/Not a shared folder/);
  }, 30_000);

  it('carries a chat between the app and Claude', async () => {
    allow = true;
    const waiting = call('wait_for_message');
    await new Promise((r) => setTimeout(r, 500));
    expect(connector.view().listening).toBe(true);
    connector.send('fix the title');
    expect((await waiting).text).toContain('fix the title');
    expect((await call('reply_to_user', { text: 'Done, I fixed it.' })).error).toBe(false);
    expect(connector.view().messages.map((m) => [m.from, m.text])).toEqual([['you', 'fix the title'], ['claude', 'Done, I fixed it.']]);
    expect((await call('wait_for_message')).text).toBe('No message yet.');
    // Typed while Claude is busy: it arrives with the next result, apart from the file's text.
    connector.send('also the footer');
    const read = (await client.callTool({ name: 'read_file', arguments: { folder: shared, path: 'hello.txt' } })) as { content: { text: string }[] };
    expect(read.content.map((c) => c.text)).toEqual(['hello from my computer', expect.stringContaining('also the footer')]);
  }, 30_000);

  it('says so when the computer is off', async () => {
    connector.stop();
    // The relay waits a while before calling the computer gone.
    const other = createRelay({ publicUrl: url, password, agentToken });
    const port = Number(new URL(url).port);
    relay.closeAllConnections();
    await new Promise((done) => relay.close(done));
    relay = other;
    await new Promise<void>((done) => relay.listen(port, 'localhost', done));
    // The sign-in still works after the server restarts.
    expect((await call('list_folders')).text).toMatch(/not connected/);
  }, 30_000);
});
