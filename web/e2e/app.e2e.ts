/**
 * Drives the built app in a real browser against the real backend and a fake llama-server.
 * Run: npm run build (in web/), then npm run e2e. Needs Chrome; set CHROME_PATH if it is elsewhere.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { chromium, type Page } from 'playwright-core';
import { rules } from '../../server/src/agent/proxy.js';
import { appUrl, localKey } from '../../server/src/launch.js';
import { buildApp } from '../../server/src/app.js';
import { loadConfig } from '../../server/src/config.js';
import { KeyStore } from '../../server/src/keys.js';
import { startFake } from '../../server/test/fake-llama.js';
import { startFakeWhisper } from '../../server/test/fake-whisper.js';

const dir = mkdtempSync(join(tmpdir(), 'wai-e2e-'));
const shots = process.env.SHOTS || join(dir, 'shots');
mkdirSync(shots, { recursive: true });
const keys = new KeyStore(dir);
const admin = keys.create('admin', true).key;
const user = keys.create('user').key;

const fake = await startFake({ router: true, vision: true, audio: true, delayMs: 5 });
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const config = loadConfig({ DATA_DIR: dir, LLAMA_URL: fake.url, RATE_LIMIT_PER_MINUTE: '10000', BROWSER_HEADLESS: 'true', BROWSER_PATH: chrome, ALLOW_HOST_SHELL: 'true' });

// A page for the agent's browser, and a second fake standing in for an outside API.
const site = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<title>Den</title><button onclick="document.body.append(\' The wolf howled.\')">Howl</button>');
});
await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
const siteUrl = `http://127.0.0.1:${(site.address() as { port: number }).port}/`;
rules.allow = (address) => address === '127.0.0.1'; // only for this test
const outside = await startFake({});
const providersFile = join(dir, 'providers.json');
const app = buildApp(config, () => {});
const url = await app.listen({ host: '127.0.0.1', port: 0 });

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--no-sandbox'],
});

const problems: string[] = [];
function watch(page: Page) {
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(m.text());
  });
  page.on('dialog', (d) => void d.accept());
}

const step = async (name: string, run: () => Promise<void>) => {
  try {
    await run();
    console.log(`ok    ${name}`);
  } catch (error) {
    console.log(`FAIL  ${name}: ${(error as Error).message.split('\n').slice(0, 4).join(' | ')}`);
    process.exitCode = 1;
  }
};

const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, permissions: ['microphone'], acceptDownloads: true });
const page = await context.newPage();
page.setDefaultTimeout(8000);
watch(page);

const reply = () => page.locator('.reply').last();
const chats = fake.requests;
const lastChat = () => chats.filter((r) => r.path === '/v1/chat/completions').at(-1)!.body;
const box = () => page.getByRole('textbox', { name: 'Message', exact: true });
const ask = async (text: string) => {
  seen = chatCount();
  await box().fill(text);
  await box().press('Enter');
};
const chatCount = () => chats.filter((r) => r.path === '/v1/chat/completions').length;
let seen = 0;
/** Waits until a new request reached the model and the reply finished. */
const done = async () => {
  for (let i = 0; chatCount() <= seen; i++) {
    assert.ok(i < 300, 'no request reached the model');
    await page.waitForTimeout(20);
  }
  await page.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'detached' });
  await page.waitForTimeout(250); // tool rounds and saving
  await page.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'detached' });
  seen = chatCount();
};
const settings = async (tab: string) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: tab }).click();
};
const close = () => page.getByRole('button', { name: 'Close settings' }).click();
const toggle = (name: string) => page.getByRole('switch', { name, exact: true }).click();

await step('asks for an API key, then connects', async () => {
  await page.goto(url);
  await page.getByText('Hello there').waitFor();
  await page.getByText('API key needed').waitFor();
  await page.screenshot({ path: join(shots, 'welcome.png') });
  await page.getByRole('button', { name: 'Open settings' }).click();
  await page.locator('input[type=password]').fill(admin);
  await close();
  await page.getByText('API key needed').waitFor({ state: 'detached' });
  const first = page.getByRole('dialog', { name: 'Choose a workspace' });
  await first.getByRole('button', { name: 'Use the built-in workspace' }).click();
  await first.waitFor({ state: 'detached' });
});

await step('streams a sanitized Markdown reply with stats and thoughts', async () => {
  await ask('hello world');
  await reply().locator('.code').waitFor();
  await done();
  assert.equal(await reply().locator('img').count(), 0);
  assert.ok(await reply().locator('.hljs-keyword').count());
  await reply().getByText('12.5 t/s').waitFor();
  await reply().getByRole('button', { name: /^Thought/ }).click();
  await reply().getByText('Thinking about it.').waitFor();
  assert.equal(lastChat().reasoning_budget_tokens, -1);
  assert.doesNotMatch(await page.content(), /Secret-Qwen-GGUF(?![^<]*<\/option>)/);
  await page.screenshot({ path: join(shots, 'chat.png') });
});

await step('thinking menu changes the request', async () => {
  await page.getByRole('button', { name: 'Max' }).click();
  await page.getByRole('menuitemradio', { name: /Low/ }).click();
  await ask('second');
  await done();
  assert.equal(lastChat().reasoning_budget_tokens, 512);
});

await step('edit and regenerate keep earlier versions', async () => {
  seen = chatCount();
  await page.getByRole('button', { name: 'Regenerate' }).last().click();
  await done();
  await reply().getByText('2/2').waitFor();
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Edit message' }).fill('changed question');
  seen = chatCount();
  await page.getByRole('button', { name: 'Send', exact: true }).first().click();
  await done();
  await reply().getByText('You said: changed question').waitFor();
  await page.getByRole('button', { name: 'Previous version' }).first().click();
  await page.locator('.bubble', { hasText: 'hello world' }).waitFor();
});

await step('shows a live status line with a timer', async () => {
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await ask('long '.repeat(1500));
  const status = reply().locator('.activity', { has: page.locator('.spinner') });
  await status.getByText('Writing the answer').waitFor();
  await status.locator('.elapsed', { hasText: /[2-9]s/ }).waitFor();
  await page.screenshot({ path: join(shots, 'working.png') });
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await status.waitFor({ state: 'detached' });
  seen = chatCount();
});

await step('stop ends a reply', async () => {
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await ask('long '.repeat(400));
  await reply().getByText('Hello from').waitFor();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await reply().getByText('Stopped.').waitFor();
});

await step('browser tools run, and JavaScript is isolated', async () => {
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await ask('what time is it');
  await done();
  await reply().getByRole('button', { name: /checked the time/ }).waitFor();
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await ask('use javascript');
  await done();
  const result = lastChat().messages.at(-1);
  assert.equal(result.role, 'tool');
  assert.match(result.content, /=> 42/);
  assert.match(result.content, /null/); // opaque origin
});

await step('agent writes files, browses, and asks before clicking', async () => {
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await ask('save a note');
  await done();
  // The chat made its own workspace and wrote there.
  const made = join(dir, 'workspace', 'wolfras-workspaces');
  const notes = readdirSync(made).map((f) => join(made, f, 'note.txt')).filter(existsSync);
  assert.equal(readFileSync(notes[0]!, 'utf8'), 'remember the wolf');
  await reply().getByRole('button', { name: /wrote a file/ }).waitFor();
  await ask(`browse ${siteUrl}`);
  await done();
  assert.match(lastChat().messages.at(-1).content, /Den[\s\S]*\[1\] button/);
  await ask('click the button');
  const card = page.getByRole('region', { name: 'Permission request' });
  await card.getByText('browser_click').waitFor();
  await card.getByRole('button', { name: 'Allow once' }).click();
  await done();
  assert.match(lastChat().messages.at(-1).content, /The wolf howled/);
});

await step('runs shell commands with approval, helpers, and plan mode', async () => {
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await ask('run the shell');
  const card = page.getByRole('region', { name: 'Permission request' });
  await card.getByText('run_command').waitFor();
  await page.screenshot({ path: join(shots, 'approval.png') });
  await card.getByRole('button', { name: 'Allow once' }).click();
  await done();
  assert.match(lastChat().messages.at(-1).content, /shell-works-42/);
  await reply().getByRole('button', { name: /ran commands/ }).waitFor();
  await ask('ask a helper');
  await done();
  assert.equal(lastChat().messages.at(-1).content, 'Helper finished the job');
  await page.getByRole('combobox', { name: 'Permission mode' }).selectOption('plan');
  await ask('hello planner');
  await done();
  const names = lastChat().tools.map((t: { function: { name: string } }) => t.function.name);
  assert.ok(names.includes('read_file') && !names.includes('write_file') && !names.includes('run_command'));
  assert.match(lastChat().messages[0].content, /Plan mode/);
  await page.getByRole('combobox', { name: 'Permission mode' }).selectOption('ask');
});

await step('works in a folder the user picks', async () => {
  const project = mkdtempSync(join(tmpdir(), 'wai-project-'));
  await page.getByRole('button', { name: 'New', exact: true }).click();
  page.removeAllListeners('dialog');
  page.once('dialog', (d) => void d.accept(project));
  await page.getByRole('button', { name: 'Working folder' }).click();
  await page.getByRole('button', { name: 'Working folder' }).filter({ hasText: 'wai-project-' }).waitFor();
  await page.getByRole('combobox', { name: 'Permission mode' }).selectOption('edits');
  await ask('save a note');
  await done();
  assert.equal(readFileSync(join(project, 'note.txt'), 'utf8'), 'remember the wolf');
  await page.getByRole('combobox', { name: 'Permission mode' }).selectOption('ask');
  page.on('dialog', (d) => void d.accept());
  page.once('dialog', () => {});
  rmSync(project, { recursive: true });
});

await step('a terminal to type in, a files view, and bypass mode', async () => {
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('tab', { name: 'Terminal' }).click();
  const input = page.getByRole('textbox', { name: 'Terminal command' });
  const out = page.getByLabel('Terminal output');
  await input.fill('mkdir -p den && cd den && echo typed-$((40+2))');
  await input.press('Enter');
  await out.getByText('typed-42', { exact: true }).waitFor();
  await input.fill('pwd; exit 3');
  await input.press('Enter');
  await out.getByText('exit code 3').waitFor();
  assert.match(await out.locator('pre').last().innerText(), /\/den$/m);
  await page.screenshot({ path: join(shots, 'terminal.png') });

  await page.getByRole('tab', { name: 'Files' }).click();
  writeFileSync(join(dir, 'workspace', 'note.txt'), 'remember the wolf');
  await page.getByRole('button', { name: 'Refresh files' }).click();
  await page.getByRole('textbox', { name: 'Filter files' }).fill('note');
  await page.locator('.tree').getByRole('button', { name: 'note.txt', exact: true }).click();
  await page.locator('.files-view .code', { hasText: 'remember the wolf' }).waitFor();
  await page.screenshot({ path: join(shots, 'files.png') });
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('textbox', { name: 'Edit note.txt' }).fill('the wolf was edited\nsecond line');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).waitFor({ state: 'detached' });
  assert.equal(readFileSync(join(dir, 'workspace', 'note.txt'), 'utf8'), 'the wolf was edited\nsecond line');
  // Changed on disk meanwhile: saving must not overwrite it.
  await page.getByRole('textbox', { name: 'Edit note.txt' }).fill('my version');
  writeFileSync(join(dir, 'workspace', 'note.txt'), 'their version');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('changed on disk').waitFor();
  assert.equal(readFileSync(join(dir, 'workspace', 'note.txt'), 'utf8'), 'their version');
  await page.getByRole('button', { name: 'Add to chat' }).click();
  assert.match(await box().inputValue(), /@note\.txt/);
  await box().fill('');

  await page.getByRole('combobox', { name: 'Permission mode' }).selectOption('bypass');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await ask('run the shell');
  await done();
  assert.equal(await page.getByRole('region', { name: 'Permission request' }).count(), 0);
  assert.match(lastChat().messages.at(-1).content, /shell-works-42/);
  assert.match(lastChat().messages[0].content, /Bypass mode/);
  await page.getByRole('combobox', { name: 'Permission mode' }).selectOption('ask');
});

await step('the launcher address signs in by itself', async () => {
  const fresh = await browser.newContext();
  const other = await fresh.newPage();
  await other.goto(appUrl(Number(new URL(page.url()).port), localKey(dir)));
  await other.getByText('Hello there').waitFor();
  await other.getByText('API key needed').waitFor({ state: 'detached' });
  await other.waitForTimeout(800);
  assert.equal(await other.getByText('API key needed').count(), 0);
  assert.equal(new URL(other.url()).hash, '');
  await fresh.close();
});

await step('an outside model can be picked and answers', async () => {
  writeFileSync(providersFile, JSON.stringify([{ name: 'acme', baseUrl: `${outside.url}/v1`, apiKey: 'sk-test', models: ['big-model'] }]));
  await page.reload();
  await page.getByRole('combobox', { name: 'Model' }).selectOption('acme::big-model');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await box().fill('hello outside');
  await page.keyboard.press('Enter');
  await reply().getByText('You said: hello outside').waitFor();
  const sent = outside.requests.filter((r) => r.path === '/v1/chat/completions').at(-1)!.body;
  assert.equal(sent.model, 'big-model');
  assert.ok(sent.messages[0].content.startsWith('You are Wolfras AI'));
  assert.equal(sent.cache_prompt, undefined);
  await page.getByRole('combobox', { name: 'Model' }).selectOption({ index: 0 });
  seen = chatCount();
});

await step('queue, live view, command search, undo and advanced panel', async () => {
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await ask('long '.repeat(600));
  await page.locator('.running-card').waitFor();
  // A second chat starts at once, beside the first.
  const longId = await page.locator('.running-card strong').innerText();
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await box().fill('beside it');
  await box().press('Enter');
  await page.locator('.running-card').nth(1).waitFor();
  assert.equal(await page.locator('.queued').count(), 0);
  // A second message to a chat that is still answering waits its turn.
  await page.locator('.running-card', { hasText: longId }).click();
  await box().fill('queued hello');
  await page.getByRole('button', { name: 'Queue', exact: true }).click();
  await page.locator('.queued', { hasText: 'queued hello' }).waitFor();
  // Sent now instead: it joins the reply being written, which is not stopped.
  await box().fill('steer this way');
  await page.getByRole('button', { name: 'Send now' }).click();
  await page.getByText('Your message goes to the AI at its next step.').waitFor();
  assert.equal(await page.locator('.queued', { hasText: 'steer this way' }).count(), 0);
  await page.screenshot({ path: join(shots, 'queue.png') });
  await page.locator('.queued').waitFor({ state: 'detached', timeout: 60_000 });
  await page.locator('.running-card').first().waitFor({ state: 'detached', timeout: 60_000 });
  await page.locator('.user .bubble', { hasText: 'queued hello' }).waitFor();
  await page.locator('.user .bubble', { hasText: 'steer this way' }).waitFor();
  assert.ok(fake.requests.some((r) => JSON.stringify(r).includes('steer this way')), 'the model was given the steering message');
  seen = chatCount();

  await page.getByRole('button', { name: 'New', exact: true }).click();
  await ask('save a note');
  await done();
  // The browser panel: typing in the address bar is itself how you browse, no button needed first.
  await page.getByRole('tab', { name: 'Browser' }).click();
  const bar = page.getByRole('textbox', { name: 'Search or enter a URL' });
  await page.getByRole('button', { name: 'Or open a blank page' }).or(page.locator('.browser-page')).first().waitFor();
  assert.ok(await bar.evaluate((el) => el === document.activeElement), 'the address bar is focused and ready to type into');
  await bar.fill('https://example.invalid/');
  await bar.press('Enter');
  await page.locator('.browser-page').waitFor({ timeout: 45_000 });
  await page.locator('.browser-page').click();
  await page.screenshot({ path: join(shots, 'browser.png') });
  await page.getByRole('combobox', { name: 'Browser' }).selectOption('chrome');
  await page.getByRole('button', { name: 'Close browser' }).click();
  await page.getByRole('button', { name: 'Or open a blank page' }).waitFor();
  await page.getByRole('combobox', { name: 'Browser' }).selectOption('auto');

  // Export data: downloads a zip of the browser's saved sign-ins.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export data' }).click(),
  ]);
  assert.equal(download.suggestedFilename(), 'wolfras-browser-data.zip');

  await page.getByRole('tab', { name: 'Code' }).click();
  await page.locator('.diff .added', { hasText: 'remember the wolf' }).waitFor();
  await page.screenshot({ path: join(shots, 'changes.png') });
  await page.getByRole('button', { name: 'Undo changes' }).click();
  await page.getByRole('button', { name: 'Undo changes' }).waitFor({ state: 'detached' });

  await page.keyboard.press('Control+k');
  await page.getByRole('textbox', { name: 'Command' }).fill('terminal');
  await page.keyboard.press('Enter');
  assert.equal(await page.getByRole('tab', { name: 'Terminal' }).getAttribute('aria-selected'), 'true');
  await page.getByRole('button', { name: 'Advanced' }).click();
  await page.getByText(/^[\d.]+ of [\d.]+ GB$/).waitFor();
  await page.screenshot({ path: join(shots, 'advanced.png') });
  await page.keyboard.press('Escape');
});

await step('an API key can be added from the model picker', async () => {
  await page.getByRole('combobox', { name: 'Model' }).selectOption('+api');
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('heading', { name: 'External APIs' }).waitFor();
  await dialog.getByLabel('Provider name').fill(' mine ');
  await dialog.getByLabel('Base URL').fill(`${outside.url}/v1`);
  await dialog.getByLabel('Provider API key').fill('sk-mine');
  await dialog.getByRole('button', { name: 'Fetch models' }).click();
  await dialog.getByRole('textbox', { name: 'Filter models' }).waitFor();
  await page.screenshot({ path: join(shots, 'fetch-models.png') });
  await dialog.locator('.picks').getByRole('button', { name: 'Choose all shown' }).click();
  await dialog.getByLabel('Models (optional)').fill('tiny-model');
  await dialog.locator('.picks').getByRole('button', { name: 'Clear shown' }).click();
  await dialog.getByRole('button', { name: 'Add provider' }).click();
  await dialog.locator('.model', { hasText: 'mine' }).waitFor();
  await page.screenshot({ path: join(shots, 'api-key.png') });
  await close();
  await page.getByRole('combobox', { name: 'Model' }).locator('option', { hasText: 'tiny-model' }).waitFor({ state: 'attached' });
});

await step('rename, search, export and delete conversations', async () => {
  const row = page.locator('.sidebar li', { hasText: 'use javascript' });
  await row.hover();
  await row.getByRole('button', { name: /Options/ }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByRole('textbox', { name: 'Conversation name' }).fill('Renamed chat');
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'Search conversations' }).fill('renamed');
  assert.equal(await page.locator('.sidebar li').count(), 1);
  await page.getByRole('textbox', { name: 'Search conversations' }).press('Escape');
  const renamed = page.locator('.sidebar li', { hasText: 'Renamed chat' });
  await renamed.hover();
  await renamed.getByRole('button', { name: /Options/ }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Export' }).click();
  const file = join(dir, 'one.jsonl');
  await (await download).saveAs(file);
  await renamed.hover();
  await renamed.getByRole('button', { name: /Options/ }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await renamed.waitFor({ state: 'detached' });
  await settings('Data');
  await page.getByTestId('import-input').setInputFiles(file);
  await page.getByText('Imported 1 conversation').waitFor();
  await close();
  await renamed.waitFor();
});

await step('system message, custom JSON and send-on-Enter', async () => {
  await settings('General');
  await page.locator('.modal textarea').fill('Be brief.');
  await toggle('Send message on Enter');
  await page.getByRole('dialog').getByRole('button', { name: 'Developer' }).click();
  await page.locator('.modal textarea').first().fill('{"temperature": 0.1');
  await page.getByText('Not saved').waitFor();
  await page.locator('.modal textarea').first().fill('{"temperature": 0.1}');
  await page.locator('.modal textarea').nth(1).fill('.welcome h1 { letter-spacing: 3px; }');
  await toggle('Pre-fill KV cache after each response');
  await close();
  await page.getByRole('button', { name: 'New', exact: true }).click();
  assert.equal(await page.locator('.welcome h1').evaluate((e) => getComputedStyle(e).letterSpacing), '3px');
  await box().fill('line one');
  await box().press('Enter');
  assert.equal(await box().inputValue(), 'line one\n');
  seen = chatCount();
  await box().press('Control+Enter');
  await done();
  await page.waitForTimeout(400);
  const bodies = chats.filter((r) => r.path === '/v1/chat/completions').slice(-2).map((r) => r.body);
  assert.match(bodies[0].messages[0].content, /^You are Wolfras AI\.[\s\S]*Be brief\.$/);
  assert.equal(bodies[0].temperature, 0.1);
  assert.equal(bodies[1].max_tokens, 0);
});

await step('LLM titles and tabs', async () => {
  await settings('Chat');
  await page.getByRole('radio', { name: 'Generate title with LLM' }).check();
  await toggle('Conversation tabs');
  await close();
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await box().fill('give me a title');
  await box().press('Control+Enter');
  await page.locator('.sidebar li', { hasText: 'A short title' }).waitFor();
  await page.getByRole('tab', { name: 'A short title' }).waitFor();
});

await step('attaches text, image, PDF and audio', async () => {
  await page.getByRole('button', { name: 'New', exact: true }).click();
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = c.height = 20;
    return c.toDataURL().split(',')[1]!;
  });
  const wav = Buffer.alloc(44 + 3200);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + 3200, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(3200, 40);
  const pdfPage = await context.newPage();
  await pdfPage.setContent('<p>Quarterly PDF words</p>');
  const pdf = await pdfPage.pdf();
  await pdfPage.close();
  await page.getByTestId('file-input').setInputFiles([
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('secret sauce') },
    { name: 'dot.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') },
    { name: 'doc.pdf', mimeType: 'application/pdf', buffer: pdf },
    { name: 'sound.wav', mimeType: 'audio/wav', buffer: wav },
  ]);
  await page.locator('.attachment').nth(3).waitFor();
  await box().fill('read these');
  seen = chatCount();
  await box().press('Control+Enter');
  await done();
  await page.locator('.voice .help').waitFor();
  const parts = lastChat().messages.find((m: any) => Array.isArray(m.content) && m.content.some((p: any) => p.text === 'read these'));
  const sent = JSON.stringify(parts ?? chats.map((r) => r.body));
  assert.match(sent, /secret sauce/);
  assert.equal((sent.match(/"image_url":\{/g) ?? []).length, 2);
  assert.match(sent, /input_audio/);
});

await step('records a voice message', async () => {
  await page.getByRole('button', { name: 'Record voice message' }).click();
  await page.waitForTimeout(900);
  await page.screenshot({ path: join(shots, 'recording.png') });
  await page.getByRole('button', { name: 'Finish recording' }).click();
  await page.locator('.attachment .voice').waitFor();
  await page.getByRole('button', { name: 'Remove Voice message' }).click();
});

await step('admin manages models; names follow the setting', async () => {
  await settings('Models');
  await page.locator('.model', { hasText: 'Secret-Qwen' }).getByText('in use').waitFor();
  await page.screenshot({ path: join(shots, 'models.png') });
  await page.getByRole('dialog').getByLabel(/Model names/).selectOption('raw');
  await page.locator('.model', { hasText: 'Qwen/Secret-Qwen-GGUF:Q4_K_M' }).first().waitFor();
  await page.locator('.model', { hasText: 'gemma' }).first().getByRole('button', { name: 'Use' }).click();
  await page.waitForTimeout(300);
  assert.ok(chats.some((r) => r.path === '/models/load' && r.body.model.includes('gemma')));
  await close();
});

await step('settings search, themes and persistence', async () => {
  await settings('General');
  await page.getByRole('textbox', { name: 'Search settings' }).fill('echo');
  await page.getByText('Echo cancellation').waitFor();
  await page.screenshot({ path: join(shots, 'voice.png') });
  await page.getByRole('textbox', { name: 'Search settings' }).fill('');
  await page.getByRole('dialog').getByRole('button', { name: 'General' }).click();
  await page.getByRole('radio', { name: 'light' }).click();
  await page.screenshot({ path: join(shots, 'light.png') });
  await close();
  await page.reload();
  await page.getByText('Hello there').waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  assert.ok((await page.locator('.sidebar li').count()) > 3);
});

await step('the accent colour changes at once, is checked, and is remembered', async () => {
  const accent = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
  const sendRed = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--danger').trim());
  assert.equal(await accent(), '#c6613f');
  const red = await sendRed();
  await settings('General');
  await page.getByRole('radio', { name: 'Violet' }).click();
  assert.equal(await accent(), '#5b46e5');
  const hex = page.getByRole('textbox', { name: 'Custom accent colour' });
  await hex.fill('#12');
  assert.equal(await hex.getAttribute('aria-invalid'), 'true');
  assert.equal(await accent(), '#5b46e5');
  await hex.fill('#228899');
  assert.equal(await accent(), '#228899');
  assert.equal(await sendRed(), red);
  await page.screenshot({ path: join(shots, 'accent.png') });
  await close();
  await page.reload();
  await page.getByText('Hello there').waitFor();
  assert.equal(await accent(), '#228899');
  await settings('General');
  await page.getByRole('radio', { name: 'Rust (default)' }).click();
  await page.getByRole('radio', { name: 'dark' }).click();
  await close();
  await page.screenshot({ path: join(shots, 'rust-dark.png') });
  await settings('General');
  await page.getByRole('radio', { name: 'light' }).click();
  await close();
});

await step('a normal user sees only Wolfras AI', async () => {
  await settings('General');
  await page.locator('input[type=password]').fill(user);
  await page.waitForTimeout(900);
  await page.getByRole('dialog').getByRole('button', { name: 'Models' }).click();
  await page.getByText('Signed-in users see one model').waitFor();
  await close();
  assert.equal(await page.getByRole('combobox', { name: 'Model' }).count(), 0);
});

await step('delete all data', async () => {
  await settings('Data');
  await page.getByRole('button', { name: 'Delete all' }).click();
  await page.getByText('API key needed').waitFor();
  assert.equal(await page.locator('.sidebar li').count(), 0);
});

await step('fits a phone screen', async () => {
  await page.setViewportSize({ width: 375, height: 740 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 375));
  await page.screenshot({ path: join(shots, 'phone.png') });
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('dialog').waitFor();
  await page.screenshot({ path: join(shots, 'phone-settings.png') });
  await close();
});

await step('shows the banner when the server is down, and Retry recovers', async () => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.route('**/api/health', (r) => r.fulfill({ json: { ok: true, upstream: false } }));
  await page.reload();
  await page.getByText('Server unavailable').waitFor();
  await page.screenshot({ path: join(shots, 'down.png') });
  await page.unroute('**/api/health');
  await page.getByRole('button', { name: 'Retry' }).click();
  await page.getByText('Server unavailable').waitFor({ state: 'detached' });
});

await step('the offline model stays off until it is turned on', async () => {
  const lazyDir = mkdtempSync(join(tmpdir(), 'wai-lazy-'));
  const key = new KeyStore(lazyDir).create('me', true).key;
  const model = await startFake({ router: true, loadMs: 500 });
  const lazy = buildApp(loadConfig({ DATA_DIR: lazyDir, LLAMA_URL: model.url, MODEL_ON_DEMAND: 'true' }), () => {});
  const address = await lazy.listen({ host: '127.0.0.1', port: 0 });
  const fresh = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const tab = await fresh.newPage();
  watch(tab);
  await tab.goto(`${address}/#key=${key}`);
  await tab.getByRole('button', { name: 'Use the built-in workspace' }).click();
  await tab.getByText('The offline model is off').waitFor();
  await tab.screenshot({ path: join(shots, 'model-off.png') });
  assert.ok(!model.requests.some((r) => r.path === '/models/load' || r.path.startsWith('/props')));
  await tab.getByRole('button', { name: 'Settings', exact: true }).click();
  await tab.getByRole('dialog').getByRole('button', { name: 'Models' }).click();
  await tab.getByRole('switch', { name: 'Use the offline model' }).click();
  await tab.getByRole('button', { name: 'Close settings' }).click();
  await tab.getByText('Loading the model').waitFor();
  await tab.getByText('Loading the model').waitFor({ state: 'detached', timeout: 15_000 });
  await tab.getByRole('textbox', { name: 'Message', exact: true }).fill('hello now');
  await tab.keyboard.press('Enter');
  await tab.getByText('You said: hello now').waitFor();
  await fresh.close();
  await lazy.close();
  model.server.close();
  rmSync(lazyDir, { recursive: true, force: true });
});

await step('speaks a message and reviews it before sending', async () => {
  const voiceDir = mkdtempSync(join(tmpdir(), 'wai-voice-'));
  const key = new KeyStore(voiceDir).create('me', true).key;
  const model = await startFake({ router: true });
  const whisper = await startFakeWhisper({ said: 'turn on the porch light' });
  const voice = buildApp(loadConfig({ DATA_DIR: voiceDir, LLAMA_URL: model.url, WHISPER_URL: whisper.url }), () => {});
  const address = await voice.listen({ host: '127.0.0.1', port: 0 });
  const fresh = await browser.newContext({ viewport: { width: 1366, height: 768 }, permissions: ['microphone'] });
  const tab = await fresh.newPage();
  watch(tab);
  await tab.goto(`${address}/#key=${key}`);
  await tab.getByRole('button', { name: 'Use the built-in workspace' }).click();
  await tab.getByRole('button', { name: 'Speak your message' }).click();
  await tab.waitForTimeout(500);
  await tab.screenshot({ path: join(shots, 'dictating.png') });
  await tab.getByRole('button', { name: 'Finish recording' }).click();
  const tabBox = tab.getByRole('textbox', { name: 'Message', exact: true });
  await tab.getByText('turn on the porch light').waitFor();
  assert.equal(await tabBox.inputValue(), 'turn on the porch light');
  assert.ok(whisper.requests.length > 0);
  await tab.keyboard.press('Enter');
  await tab.getByText('You said: turn on the porch light').waitFor();
  await fresh.close();
  await voice.close();
  model.server.close();
  whisper.server.close();
  rmSync(voiceDir, { recursive: true, force: true });
});

await step('no page errors', async () => assert.deepEqual(problems, []));

await browser.close();
await app.close();
fake.server.close();
outside.server.close();
site.close();
if (!process.env.SHOTS) rmSync(dir, { recursive: true, force: true });
