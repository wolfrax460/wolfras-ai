import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { KeyStore } from '../src/keys.js';
import { startFake } from './fake-llama.js';

it('says the model is loading instead of waiting for it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wai-load-'));
  const key = new KeyStore(dir).create('a', true).key;
  const fake = await startFake({ router: true, loadMs: 200 });
  const app = buildApp(loadConfig({ DATA_DIR: dir, LLAMA_URL: fake.url }), () => {});
  const info = async () => (await app.inject({ url: '/api/info', headers: { authorization: `Bearer ${key}` } })).json();

  expect(await info()).toMatchObject({ loading: true, capabilities: null });
  expect(await info()).toMatchObject({ loading: true });
  expect(fake.requests.filter((r) => r.path === '/models/load')).toHaveLength(1);
  expect(fake.requests.some((r) => r.path.startsWith('/props'))).toBe(false);

  await new Promise((r) => setTimeout(r, 300));
  const ready = await info();
  expect(ready.loading).toBeUndefined();
  expect(ready.capabilities.tools).toBe(true);
  await app.close();
  fake.server.close();
});

it('leaves the model out of memory until the admin turns it on', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wai-off-'));
  const keys = new KeyStore(dir);
  const headers = { authorization: `Bearer ${keys.create('a', true).key}` };
  const fake = await startFake({ router: true, loadMs: 50 });
  const app = buildApp(loadConfig({ DATA_DIR: dir, LLAMA_URL: fake.url, OPEN_APP: 'true' }), () => {});
  const info = async () => (await app.inject({ url: '/api/info', headers })).json();
  const chat = () => app.inject({ method: 'POST', url: '/v1/chat/completions', headers, payload: { messages: [{ role: 'user', content: 'hi' }] } });
  const touched = () => fake.requests.filter((r) => r.path.startsWith('/props') || r.path === '/models/load' || r.path === '/v1/chat/completions');

  expect(await info()).toMatchObject({ off: true, capabilities: null });
  expect((await chat()).statusCode).toBe(409);
  expect(touched()).toHaveLength(0);

  await app.inject({ method: 'POST', url: '/api/local-model', headers, payload: { on: true } });
  expect(await info()).toMatchObject({ loading: true });
  await new Promise((r) => setTimeout(r, 100));
  expect((await info()).capabilities.tools).toBe(true);
  expect((await chat()).statusCode).toBe(200);

  await app.inject({ method: 'POST', url: '/api/local-model', headers, payload: { on: false } });
  expect(fake.requests.some((r) => r.path === '/models/unload')).toBe(true);
  expect(await info()).toMatchObject({ off: true });
  await app.close();
  fake.server.close();
});
