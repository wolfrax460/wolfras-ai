/**
 * Drives the installed desktop app against a fake llama-server.
 * Install first (scripts/install.mjs), then: WOLFRAS_APP=<folder> npm run e2e:desktop --prefix web
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright-core';
import { startFake } from '../../server/test/fake-llama.js';

const folder = resolve(process.env.WOLFRAS_APP!);
const executablePath = join(folder, process.platform === 'win32' ? 'WolfrasAI.exe' : 'WolfrasAI');
const port = 3999;
const fake = await startFake({ router: true, delayMs: 5 });
const work = mkdtempSync(join(tmpdir(), 'wai-pick-'));
rmSync(join(folder, 'data'), { recursive: true, force: true });

const listening = () =>
  new Promise<boolean>((done) => {
    const socket = createConnection(port, '127.0.0.1', () => (socket.destroy(), done(true)));
    socket.on('error', () => done(false));
  });

async function launch() {
  const app = await _electron.launch({
    executablePath,
    args: process.platform === 'linux' ? ['--no-sandbox'] : [],
    env: { ...(process.env as Record<string, string>), PORT: String(port), LLAMA_URL: fake.url, MODEL_ON_DEMAND: 'false' },
  });
  const page = await app.firstWindow();
  await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor({ timeout: 60_000 });
  // Asked once per computer, then remembered.
  const first = page.getByRole('dialog', { name: 'Choose a workspace' });
  if (await first.waitFor({ timeout: 5000 }).then(() => true, () => false)) {
    await first.getByRole('button', { name: 'Use the built-in workspace' }).click();
    await first.waitFor({ state: 'detached' });
  }
  return { app, page };
}

const errors: string[] = [];
let { app, page } = await launch();
page.on('pageerror', (e) => errors.push(e.message));
assert.equal(new URL(page.url()).hash, '', 'the key is taken out of the address');

await page.getByRole('textbox', { name: 'Message', exact: true }).fill('hello desktop');
await page.getByRole('button', { name: 'Send', exact: true }).click();
await page.getByText('hello desktop').first().waitFor();
for (let i = 0; i < 100 && !fake.requests.length; i++) await new Promise((r) => setTimeout(r, 100));
assert.ok(fake.requests.length, 'the model got the message');
console.log('ok  signed in by itself and sent a message');

await app.evaluate(({ dialog }, picked) => {
  dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [picked] })) as typeof dialog.showOpenDialog;
  dialog.showMessageBoxSync = (() => 1) as typeof dialog.showMessageBoxSync;
}, work);
await page.getByRole('button', { name: 'Working folder' }).click();
await page.getByRole('button', { name: 'Working folder' }).filter({ hasText: 'wai-pick-' }).waitFor();
assert.equal(await page.evaluate(() => confirm('again?')), false, 'confirm() goes to the native box');
console.log('ok  folder picker and confirm box');
if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, 'desktop-app.png') });

// A real shell on this computer: type a command and read what it prints.
if (!(await page.getByRole('tab', { name: 'Terminal' }).isVisible())) await page.getByRole('button', { name: 'Terminal', exact: true }).click();
await page.getByRole('tab', { name: 'Terminal' }).click();
const shellName = process.platform === 'win32' ? ['Command Prompt', 'PowerShell'] : ['bash'];
for (const name of shellName) {
  if (!(await page.getByRole('menu', { name: 'Shells' }).isVisible())) await page.getByRole('button', { name: 'New terminal' }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
  const rows = page.locator('.pty .xterm-rows');
  await rows.filter({ hasText: /[$>#]/ }).waitFor({ timeout: 30_000 });
  // The sum is only in the output, never in the typed line.
  await page.keyboard.type(name === 'Command Prompt' ? 'set /a 6000+789' : 'echo $((6000+789))');
  await page.keyboard.press('Enter');
  await rows.filter({ hasText: '6789' }).waitFor({ timeout: 30_000 });
  console.log(`ok  a real ${name} terminal ran a command`);
}
if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, 'desktop-terminal.png') });

await app.close();
assert.equal(await listening(), false, 'the server stops with the window');
console.log('ok  closing the window stops the server');

({ app, page } = await launch());
await page.getByText('hello desktop').first().waitFor();
console.log('ok  chats are still there after a restart');
await app.close();
fake.server.close();
assert.deepEqual(errors, []);
console.log('ok  no page errors');
process.exit(0);
