/**
 * Drives the installed desktop app against a fake llama-server.
 * Install first (scripts/install.mjs), then: WOLFRAS_APP=<folder> npm run e2e:desktop --prefix web
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright-core';
import { startFake } from '../../server/test/fake-llama.js';
// @ts-expect-error: plain JavaScript.
import { createRelay } from '../../connector/relay.mjs';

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

// Claude connector: set it up in Settings, then act as Claude and ask to write a file.
const relayUrl = 'http://localhost:3998';
const password = 'correct horse battery';
const relay = createRelay({ publicUrl: relayUrl, password, agentToken: 'b'.repeat(64), pollSeconds: 2 });
await new Promise<void>((done) => relay.listen(3998, 'localhost', done));
const project = mkdtempSync(join(tmpdir(), 'wai-shared-'));
await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
const modal = page.getByRole('dialog');
await modal.getByRole('button', { name: 'Claude', exact: true }).click();
await modal.getByLabel('Server address').fill(relayUrl);
await modal.getByLabel(/Computer token/).fill('b'.repeat(64));
await modal.getByRole('textbox', { name: 'Folder to share' }).fill(project);
await modal.getByRole('button', { name: 'Add', exact: true }).click();
await modal.getByRole('switch', { name: 'Let Claude connect' }).or(modal.getByRole('checkbox', { name: 'Let Claude connect' })).click();
await modal.getByRole('button', { name: 'Save', exact: true }).click();
await modal.getByRole('status').filter({ hasText: /^Connected$/ }).waitFor({ timeout: 20_000 });
await page.keyboard.press('Escape');

const form = (data: Record<string, string>) => new URLSearchParams(data);
const redirect_uri = 'https://claude.ai/api/mcp/auth_callback';
const { client_id } = (await (await fetch(`${relayUrl}/register`, { method: 'POST', body: JSON.stringify({ redirect_uris: [redirect_uri] }) })).json()) as { client_id: string };
const verifier = 'v'.repeat(64);
const code_challenge = createHash('sha256').update(verifier).digest('base64url');
const signed = await fetch(`${relayUrl}/authorize`, { method: 'POST', redirect: 'manual', body: form({ client_id, redirect_uri, code_challenge, password }) });
const code = new URL(signed.headers.get('location')!).searchParams.get('code')!;
const { access_token } = (await (await fetch(`${relayUrl}/token`, { method: 'POST', body: form({ grant_type: 'authorization_code', code, client_id, redirect_uri, code_verifier: verifier }) })).json()) as { access_token: string };
const claude = async (name: string, args: object) => {
  const answer = await fetch(`${relayUrl}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${access_token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  return ((await answer.json()) as { result: { content: { text: string }[]; isError: boolean } }).result;
};

const answerBox = (response: number) =>
  app.evaluate(({ dialog }, answer) => {
    dialog.showMessageBox = (async () => ({ response: answer, checkboxChecked: false })) as typeof dialog.showMessageBox;
  }, response);
await answerBox(1);
assert.equal((await claude('write_file', { folder: project, path: 'no.txt', content: 'x' })).isError, true);
assert.equal(existsSync(join(project, 'no.txt')), false);
await answerBox(0);
assert.equal((await claude('write_file', { folder: project, path: 'made-by-claude.txt', content: 'written by claude' })).isError, false);
assert.equal(readFileSync(join(project, 'made-by-claude.txt'), 'utf8'), 'written by claude');
console.log('ok  Claude writes a file only after Allow on the computer');
const command = await claude('run_command', { folder: project, command: process.platform === 'win32' ? 'type made-by-claude.txt' : 'cat made-by-claude.txt', shell: process.platform === 'win32' ? 'cmd' : 'linux' });
assert.match(command.content[0]!.text, /written by claude/);
await page.getByRole('tab', { name: 'Claude' }).click();
await page.locator('.claude-view').getByText('made-by-claude.txt').first().waitFor();
await page.locator('.claude-view pre', { hasText: 'written by claude' }).waitFor();
console.log('ok  the Claude tab shows the file and the command output');
const waiting = claude('wait_for_message', {});
await page.getByRole('textbox', { name: 'Message Claude' }).fill('please add a title');
await page.getByRole('textbox', { name: 'Message Claude' }).press('Enter');
assert.match((await waiting).content[0]!.text, /please add a title/);
await claude('reply_to_user', { text: 'Title added, see the file.' });
await page.locator('.bubble.claude', { hasText: 'Title added' }).waitFor();
console.log('ok  messages go to Claude and its answer shows in the tab');
if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, 'desktop-claude.png') });
relay.closeAllConnections();
relay.close();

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
