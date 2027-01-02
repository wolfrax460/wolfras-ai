/** The Wolfras AI window. It starts the engine and the server, and stops them when it closes. */
const { app, BrowserWindow, dialog, ipcMain, powerSaveBlocker, shell } = require('electron');
const { spawn, spawnSync } = require('node:child_process');
const { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } = require('node:fs');
const { createServer } = require('node:net');
const { totalmem } = require('node:os');
const { join, parse, resolve } = require('node:path');
const { parseEnv } = require('node:util');
const { createTerminals } = require('./terminals');

// Packed, this file is in <folder>/resources/app. From the source it is in <folder>/desktop.
const root = [resolve(__dirname, '../..'), resolve(__dirname, '..')].find((d) => existsSync(join(d, 'server', 'dist', 'index.js')));
const data = join(root ?? __dirname, 'data');
// Chats and window settings live next to the app, so a flash disk carries them.
app.setPath('userData', join(data, 'app-window'));

let terminals = null;
let window = null;
let server = null;
let llama = null;
let whisper = null;
let origin = '';
let quitting = false;

const settings = () => {
  try {
    return { ...parseEnv(readFileSync(join(root, '.env'), 'utf8')), ...process.env };
  } catch {
    return { ...process.env };
  }
};

const hasModels = (dir) => {
  try {
    return readdirSync(dir, { recursive: true }).some((f) => String(f).toLowerCase().endsWith('.gguf'));
  } catch {
    return false;
  }
};

function engine() {
  const name = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  const builds = readdirSync(root).filter((f) => f.startsWith('llama-'));
  return ['engine', ...builds].map((f) => join(root, f, name)).find(existsSync);
}

// Voice typing's engine: a whisper.cpp build the owner supplies, same way as llama-server.
const hasVoiceModel = (dir) => {
  try {
    return readdirSync(dir, { recursive: true }).some((f) => /^ggml-.*\.bin$/i.test(String(f).split(/[\\/]/).pop()));
  } catch {
    return false;
  }
};

function whisperEngine() {
  const name = process.platform === 'win32' ? 'whisper-server.exe' : 'whisper-server';
  const builds = readdirSync(root).filter((f) => f.startsWith('whisper-'));
  return builds.map((f) => join(root, f, name)).find(existsSync);
}

// The owner's choice of transcription model, and what is needed to restart only the speech engine.
let voice = null;
const voiceChoice = () => join(data, 'voice-model.txt');

function voiceModels(env) {
  const dir = [env.MODELS_DIR && resolve(root, env.MODELS_DIR), join(root, 'models'), join(parse(root).root, 'PortableAI', 'models')]
    .filter(Boolean)
    .find(hasVoiceModel);
  if (!dir) return { dir: '', names: [] };
  const names = readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => /^ggml-.*\.bin$/i.test(f.split(/[\\/]/).pop()))
    .sort();
  return { dir, names };
}

const chosenVoiceModel = (names) => {
  try {
    const saved = readFileSync(voiceChoice(), 'utf8').trim();
    if (names.includes(saved)) return saved;
  } catch {
    // Nothing chosen yet.
  }
  return names[0];
};

function runWhisper() {
  const args = ['--model', join(voice.dir, voice.model), '--host', '127.0.0.1', '--port', String(voice.port), '--language', 'auto'];
  whisper = spawn(voice.exe, args, { stdio: 'ignore', windowsHide: true });
  whisper.on('error', (e) => dialog.showErrorBox('The speech-to-text engine did not start', e.message));
}

async function startWhisper(env) {
  if (env.WHISPER_URL) return env.WHISPER_URL;
  const exe = whisperEngine();
  const { dir, names } = voiceModels(env);
  if (!exe || !names.length) return '';
  voice = { exe, dir, env, model: chosenVoiceModel(names), port: await freePort() };
  runWhisper();
  return `http://127.0.0.1:${voice.port}`;
}

/** Restarts the speech engine on the same port, so the server does not need to know. */
async function useVoiceModel(name) {
  if (!voice || !voiceModels(voice.env).names.includes(name)) return false;
  const old = whisper;
  if (old && old.exitCode === null) {
    const gone = new Promise((done) => old.once('exit', done));
    killTree(old);
    await Promise.race([gone, new Promise((done) => setTimeout(done, 5000))]);
  }
  voice.model = name;
  writeFileSync(voiceChoice(), name);
  runWhisper();
  return true;
}

const freePort = () =>
  new Promise((done, fail) => {
    const probe = createServer().once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

async function startEngine(env) {
  if (env.LLAMA_URL) return env.LLAMA_URL;
  const exe = engine();
  const models = [env.MODELS_DIR && resolve(root, env.MODELS_DIR), join(root, 'models'), join(parse(root).root, 'PortableAI', 'models')]
    .filter(Boolean)
    .find(hasModels);
  if (!exe || !models) return '';
  // Size the context to this computer's memory, as start-wolfras.bat does.
  const ram = Math.ceil(totalmem() / 1024 ** 3);
  const context = ram >= 15 ? 32768 : ram >= 11 ? 16384 : 8192;
  const load = ram >= 11 ? 'none' : 'auto';
  const port = await freePort();
  const args = ['--models-dir', models, '--models-max', '1', '-c', String(context), '--load-mode', load, '--host', '127.0.0.1', '--port', String(port)];
  llama = spawn(exe, args, { env: { ...env, LLAMA_CACHE: join(data, 'llama-cache') }, stdio: 'ignore', windowsHide: true });
  llama.on('error', (e) => dialog.showErrorBox('The model engine did not start', e.message));
  return `http://127.0.0.1:${port}`;
}

function startServer(env) {
  return new Promise((ready, fail) => {
    server = spawn(process.execPath, [join(root, 'server', 'dist', 'index.js')], {
      cwd: root,
      env: { ...env, ELECTRON_RUN_AS_NODE: '1', OPEN_APP: 'true' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    });
    // Kept in memory only, to show why a start failed.
    let tail = '';
    const keep = (d) => (tail = (tail + d).slice(-1500));
    server.stdout.on('data', keep);
    server.stderr.on('data', keep);
    server.on('message', (m) => {
      if (m?.type === 'ready') ready(m.url);
      if (m?.type === 'approve') void approve(m);
    });
    server.on('error', fail);
    server.on('exit', (code) => {
      if (quitting) return;
      fail(new Error(tail || `The server stopped (code ${code})`));
      if (origin) {
        dialog.showErrorBox('Wolfras AI stopped', tail || `The server stopped (code ${code})`);
        app.quit();
      }
    });
  });
}

/** Asks the owner about something Claude wants to do. No answer in time is a no. */
async function approve({ id, title, detail, seconds }) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), seconds * 1000);
  let ok = false;
  try {
    window?.flashFrame(true);
    if (window?.isMinimized()) window.restore();
    const options = { type: 'warning', title: 'Claude', message: String(title), detail: String(detail), buttons: ['Allow', 'Deny'], defaultId: 1, cancelId: 1, noLink: true, signal: stop.signal };
    const { response } = await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
    // An aborted box answers with the cancel button.
    ok = response === 0 && !stop.signal.aborted;
  } catch {
    // Closed while the app was closing.
  }
  clearTimeout(timer);
  window?.flashFrame(false);
  if (server?.connected) server.send({ type: 'approved', id, ok });
}

/** Ends a program and everything it started. */
function killTree(child) {
  if (!child?.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true });
  else child.kill('SIGKILL');
}

async function stopAll() {
  if (server && server.exitCode === null && server.connected) {
    const gone = new Promise((done) => server.once('exit', done));
    server.send('quit');
    await Promise.race([gone, new Promise((done) => setTimeout(done, 4000))]);
  }
  terminals?.stop();
  killTree(server);
  killTree(llama);
  killTree(whisper);
}

const web = (url) => /^https?:\/\//i.test(url);

const escapeHtml = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
/** The loading screen shown before the real app has anything to show: the logo's two halves slide
 * together, the name rises, and a line fills while the phase below changes. Pure vector, no image. */
let splashLoaded = null;
function splash(note) {
  // Already on screen: change only the words, so the entrance does not play again.
  if (splashLoaded) {
    const script = `{ const m = document.getElementById('m'); if (m) m.textContent = ${JSON.stringify(note)}; }`;
    void splashLoaded.then(() => window?.webContents.executeJavaScript(script)).catch(() => {});
    return;
  }
  const html = `<!doctype html><body style="margin:0;background:#000;color:#fff;font:15px system-ui;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh">
<style>
.tile{animation:pop .5s cubic-bezier(.2,1.4,.4,1) both;transform-origin:360px 774px}
.l{animation:l .7s .1s cubic-bezier(.2,.9,.3,1.2) both}
.r{animation:r .7s .1s cubic-bezier(.2,.9,.3,1.2) both,pulse 1.4s 2s ease-in-out infinite}
@keyframes pulse{50%{opacity:.45}}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}
.n{margin-top:18px;font-size:22px;animation:up .5s .5s both}
.bar{width:160px;height:3px;background:#262626;margin-top:26px;border-radius:2px;overflow:hidden;animation:up .5s .5s both}
.bar i{display:block;height:100%;background:#c4613f;transform-origin:left;animation:fill 1.4s .2s cubic-bezier(.2,.9,.3,1) both}
#m{margin-top:12px;font-size:13px;color:#9aa3b5;height:18px;animation:up .5s .5s both}
@keyframes pop{from{opacity:0;transform:scale(.5)}}
@keyframes l{from{opacity:0;transform:translateX(-24px)}}
@keyframes r{from{opacity:0;transform:translateX(24px)}}
@keyframes up{from{opacity:0;transform:translateY(12px)}}
@keyframes fill{from{transform:scaleX(0)}}
</style>
<svg viewBox="270 684 180 180" width="120" height="120" aria-hidden="true">
<rect class="tile" x="270" y="684" width="180" height="180" rx="40" fill="#fff"></rect>
<polygon class="l" fill="#0e0f1c" points="304,739 325,739 337,781 347,745 358,777 348,809 327,809"></polygon>
<polygon class="r" fill="#c4613f" points="348,739 370,739 381,781 392,739 413,739 391,809 371,809"></polygon>
</svg>
<div class="n">Wolfras AI</div>
<div class="bar"><i></i></div>
<div id="m">${escapeHtml(note)}</div>`;
  splashLoaded = window?.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {});
}

function createWindow() {
  window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 380,
    minHeight: 500,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    icon: join(__dirname, 'icon.png'),
    // Keeps working at full speed when minimised, for remote control.
    webPreferences: { preload: join(__dirname, 'preload.js'), backgroundThrottling: false },
  });
  window.removeMenu();
  // Links open in the computer's own browser, never inside the app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (web(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (origin && new URL(url).origin === origin) return;
    event.preventDefault();
    if (web(url)) void shell.openExternal(url);
  });
  window.on('closed', () => (window = null));
  splashLoaded = null;
  splash('Starting…');
}

// The page may only ask for these, and only our own page is answered.
const ours = (event) => !!origin && event.senderFrame?.url.startsWith(`${origin}/`);

ipcMain.handle('pick-folder', async (event) => {
  if (!ours(event)) return null;
  const { response } = await dialog.showMessageBox(window, {
    message: 'Which folder should the AI work in?',
    buttons: ['Choose a folder…', 'Private workspace', 'Cancel'],
    cancelId: 2,
  });
  if (response === 1) return '';
  if (response !== 0) return null;
  const picked = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
  return picked.canceled ? null : picked.filePaths[0];
});
ipcMain.handle('choose-folder', async (event) => {
  if (!ours(event)) return null;
  const picked = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
  return picked.canceled ? null : picked.filePaths[0];
});
ipcMain.handle('voice-models', (event) => (ours(event) && voice ? { names: voiceModels(voice.env).names, current: voice.model } : null));
ipcMain.handle('voice-model', (event, name) => ours(event) && useVoiceModel(String(name)));
// While the phone may be controlling the app, the computer is asked not to sleep.
let awake = null;
ipcMain.handle('keep-awake', (event, on) => {
  if (!ours(event)) return;
  if (on && awake === null) awake = powerSaveBlocker.start('prevent-app-suspension');
  else if (!on && awake !== null) {
    powerSaveBlocker.stop(awake);
    awake = null;
  }
});
// Opens the working folder in another program. The folder is never put on a command line.
ipcMain.handle('open-in', async (event, app, folder) => {
  if (!ours(event)) return;
  const dir = typeof folder === 'string' && folder ? folder : join(data, 'workspace');
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return;
  const fail = (text) => dialog.showErrorBox('Could not open the folder', `${text}\n\nFolder: ${dir}`);
  if (app === 'explorer') {
    const error = await shell.openPath(dir);
    if (error) fail(error);
  } else if (app === 'powershell') {
    spawn('cmd.exe', ['/c', 'start', '', 'powershell.exe'], { cwd: dir, stdio: 'ignore' }).on('error', (e) => fail(e.message));
  } else if (app === 'vscode') {
    const code = [process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs'), process.env.ProgramFiles]
      .filter(Boolean)
      .map((base) => join(base, 'Microsoft VS Code', 'Code.exe'))
      .find(existsSync);
    if (!code) return fail('VS Code was not found in its usual places.');
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    spawn(code, [dir], { env, detached: true, stdio: 'ignore' }).on('error', (e) => fail(e.message)).unref();
  }
});
// Native boxes: the browser's own confirm() leaves an app window unable to type on Windows.
ipcMain.on('confirm', (event, message) => {
  event.returnValue = ours(event) && dialog.showMessageBoxSync(window, { message: String(message), buttons: ['OK', 'Cancel'], cancelId: 1 }) === 0;
});
ipcMain.on('alert', (event, message) => {
  if (ours(event)) dialog.showMessageBoxSync(window, { message: String(message), buttons: ['OK'] });
  event.returnValue = null;
});

ipcMain.handle('term-shells', (event) => (ours(event) ? terminals.shells() : []));
ipcMain.handle('term-open', async (event, id, folder, cols, rows) => {
  if (!ours(event)) return { error: 'Not allowed' };
  const send = (channel, ...args) => window?.webContents.send(channel, ...args);
  try {
    const key = await terminals.open(String(id), typeof folder === 'string' ? folder : '', cols, rows,
      (k, data) => send('term-data', k, data), (k, code) => send('term-exit', k, code));
    return { key };
  } catch (error) {
    return { error: error.message };
  }
});
ipcMain.on('term-write', (event, key, data) => ours(event) && terminals.write(key, data));
ipcMain.on('term-resize', (event, key, cols, rows) => ours(event) && terminals.resize(key, cols, rows));
ipcMain.on('term-kill', (event, key) => ours(event) && terminals.kill(key));

async function start() {
  if (!root) throw new Error('The server is missing. Run the installer again.');
  terminals = createTerminals(root);
  createWindow();
  const env = settings();
  const temp = join(data, 'temp');
  mkdirSync(temp, { recursive: true });
  env.TEMP = env.TMP = temp;
  splash('Starting the offline model…');
  const llamaUrl = await startEngine(env);
  if (llamaUrl) env.LLAMA_URL = llamaUrl;
  const whisperUrl = await startWhisper(env);
  if (whisperUrl) env.WHISPER_URL = whisperUrl;
  splash('Starting the server…');
  const url = await startServer(env);
  origin = new URL(url).origin;
  // A short fade, so the app does not cut in.
  await window?.webContents.executeJavaScript("document.body.style.transition='opacity .15s';document.body.style.opacity=0;new Promise((r)=>setTimeout(r,150))").catch(() => {});
  await window?.loadURL(url);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.whenReady().then(start).catch((error) => {
    const choice = dialog.showMessageBoxSync({ type: 'error', title: 'Wolfras AI', message: 'Wolfras AI could not start', detail: error.message, buttons: ['Try again', 'Quit'], cancelId: 1 });
    if (choice === 0) app.relaunch();
    app.quit();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    void stopAll().finally(() => {
      // Last resort, so a stuck library cannot leave the app running unseen.
      setTimeout(() => process.kill(process.pid), 3000);
      app.exit();
    });
  });
}
