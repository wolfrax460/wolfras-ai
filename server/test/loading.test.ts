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
