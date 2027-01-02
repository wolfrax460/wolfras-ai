// Connects one tab you choose to Wolfras AI on this computer. It has no cookie or password access,
// and it acts only on the tab kept in storage.session.
import { injectedAct, injectedLeaving, injectedMark, injectedSnapshot } from './page.js';
import { pressKey, screenshot, typeText, upload } from './debug.js';

const DEFAULT_PORT = 3000;
const NO_APP = 'Could not reach the app. Check that it is running, that "My browser" is selected in its Browser tab, and that the port matches.';

let socket = null;
let connected = false;
let connecting = false;
let retry = null;
let delay = 1000;

const saved = () => chrome.storage.local.get({ port: DEFAULT_PORT, token: '', error: '' });
const shared = async () => (await chrome.storage.session.get({ tabId: null })).tabId;
const note = (error) => chrome.storage.local.set({ error });
const address = (port) => `ws://127.0.0.1:${port}/api/mybrowser/ws`;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// ---- This computer and the home network are never shared ----
// The same hosts are refused here and by the browser itself, on every request and redirect of the shared tab.
const LOCAL_HOSTS = [
  '([a-z0-9-]+\\.)*(localhost|local|internal|lan|home\\.arpa)\\.?',
  '[a-z0-9-]+\\.?',
  '(0|10|127)\\.[0-9]+\\.[0-9]+\\.[0-9]+',
  '(192\\.168|169\\.254)\\.[0-9]+\\.[0-9]+',
  '172\\.(1[6-9]|2[0-9]|3[01])\\.[0-9]+\\.[0-9]+',
  '100\\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\\.[0-9]+\\.[0-9]+',
  '\\[(::1?|::ffff:[0-9a-f:.]+|f[cd][0-9a-f]{2}:[0-9a-f:]*|fe[89ab][0-9a-f]:[0-9a-f:]*)\\]',
];
const localPattern = (host) => `^(https?|wss?)://([^/?#@]*@)?${host}(:[0-9]+)?([/?#]|$)`;
const LOCAL = LOCAL_HOSTS.map((host) => new RegExp(localPattern(host), 'i'));
const isPublic = (url) => /^https?:\/\//i.test(url || '') && !LOCAL.some((pattern) => pattern.test(url));
const RESOURCES = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'media', 'websocket', 'other'];

async function blockLocal(tabId) {
  const old = await chrome.declarativeNetRequest.getSessionRules();
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: old.map((rule) => rule.id),
    addRules: tabId === null ? [] : LOCAL_HOSTS.map((host, i) => ({
      id: i + 1,
      priority: 1,
      action: { type: 'block' },
      condition: { regexFilter: localPattern(host), isUrlFilterCaseSensitive: false, tabIds: [tabId], resourceTypes: RESOURCES },
    })),
  });
}

// ---- Which tab is shared ----
const inPage = async (tabId, func, ...args) => (await chrome.scripting.executeScript({ target: { tabId }, func, args }))[0]?.result;

async function mark(tabId, on) {
  await chrome.action.setBadgeText({ tabId, text: on ? 'AI' : '' }).catch(() => {});
  if (on) await chrome.action.setBadgeBackgroundColor({ tabId, color: '#c4613f' }).catch(() => {});
  await inPage(tabId, injectedMark, on).catch(() => {});
}

async function share(tabId) {
  await chrome.storage.session.remove('pending');
  const tab = await chrome.tabs.get(tabId);
  if (!isPublic(tab.url)) return note('This tab cannot be shared. Open a public web page first.');
  const before = await shared();
  if (before !== null && before !== tabId) await mark(before, false);
  await blockLocal(tabId);
  await chrome.storage.session.set({ tabId });
  await note('');
  await mark(tabId, true);
  await chrome.alarms.create('keep', { periodInMinutes: 0.5 });
  if (connected) await sendTab();
  else await connect();
}

/** Lets go of the connection before anything is awaited, so its closing is not taken for a lost app. */
function disconnect() {
  clearTimeout(retry);
  const old = socket;
  socket = null;
  connected = false;
  old?.close();
}

async function unshare() {
  disconnect();
  const tabId = await shared();
  await chrome.storage.session.remove(['tabId', 'pending']);
  await chrome.alarms.clear('keep');
  if (tabId !== null) await mark(tabId, false);
  await blockLocal(null);
}

async function describe(tabId) {
  const tab = await chrome.tabs.get(tabId);
  return { title: tab.title || '', url: tab.url || '' };
}

async function sendTab() {
  const tabId = await shared();
  if (tabId === null || !connected) return;
  socket?.send(JSON.stringify({ type: 'tab', tab: await describe(tabId) }));
}

// ---- The connection ----
async function connect() {
  if (socket || connecting) return;
  connecting = true;
  try {
    const { port, token } = await saved();
    if (!token || (await shared()) === null) return;
    const mine = new WebSocket(address(port));
    socket = mine;
    mine.onopen = () => mine.send(JSON.stringify({ type: 'auth', token }));
    mine.onmessage = (event) => socket === mine && void receive(mine, JSON.parse(event.data));
    mine.onclose = (event) => {
      if (socket !== mine) return;
      socket = null;
      connected = false;
      if (event.code === 4001) {
        void note('The app no longer accepts this pairing. Pair again.');
        void chrome.storage.local.remove('token').then(unshare);
        return;
      }
      void note(NO_APP);
      // Soon while the service worker is awake; the alarm covers the time it is not.
      retry = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 10_000);
    };
  } finally {
    connecting = false;
  }
}

async function receive(from, message) {
  if (message.type === 'ready') {
    connected = true;
    delay = 1000;
    await note('');
    await sendTab();
  } else if (message.type === 'ping') from.send(JSON.stringify({ type: 'pong' }));
  else if (message.type === 'stop') await stop();
  else if (message.type === 'unpaired') {
    await stop();
    await chrome.storage.local.remove('token');
  } else if (message.type === 'command') {
    let answer;
    try {
      answer = { type: 'result', id: message.id, ok: true, page: await run(message, from) };
    } catch (error) {
      answer = { type: 'result', id: message.id, ok: false, error: String(error?.message || error) };
    }
    if (socket === from) from.send(JSON.stringify(answer));
  }
}

async function stop() {
  await unshare();
  await note('');
}

// ---- What the AI may do ----
async function settle(tabId) {
  await sleep(700);
  for (let i = 0; i < 60 && (await chrome.tabs.get(tabId)).status !== 'complete'; i++) await sleep(250);
}

/** Attached only while one command runs, then let go. */
async function debugging(tabId, work) {
  const target = { tabId };
  await chrome.debugger.attach(target, '1.3');
  const send = (method, params) => chrome.debugger.sendCommand(target, method, params);
  const chooser = () => new Promise((done, fail) => {
    const listen = (source, method, params) => {
      if (source.tabId !== tabId || method !== 'Page.fileChooserOpened') return;
      chrome.debugger.onEvent.removeListener(listen);
      done(params);
    };
    chrome.debugger.onEvent.addListener(listen);
    setTimeout(() => fail(new Error('That element did not open a file picker')), 8000);
  });
  try {
    return await work(send, chooser);
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}

async function run(message, from) {
  const tabId = await shared();
  if (tabId === null) throw new Error('No tab is shared');
  // Stop may be pressed while a command is running.
  const stillShared = async () => {
    if (socket !== from || (await shared()) !== tabId) throw new Error('Sharing was stopped');
  };
  if (message.cmd === 'info') return describe(tabId);
  await stillShared();
  if (message.cmd === 'open') {
    if (!isPublic(message.url)) throw new Error('Only public web pages can be opened');
    // A change of only the "#" part stays in the same document.
    const samePage = (await describe(tabId)).url.split('#')[0] === message.url.split('#')[0];
    if (!samePage) await inPage(tabId, injectedLeaving, true).catch(() => {});
    await chrome.tabs.update(tabId, { url: message.url });
    await settle(tabId);
    if (!samePage && (await inPage(tabId, injectedLeaving, false).catch(() => false))) {
      throw new Error('The page did not load. It may be unreachable, blocked, or a download.');
    }
  } else if (message.cmd === 'screenshot') {
    const tab = await describe(tabId);
    if (!isPublic(tab.url)) throw new Error('This page is blocked');
    const image = await debugging(tabId, (send) => screenshot(send));
    await stillShared();
    return { ...tab, image };
  } else if (['click', 'type', 'key', 'scroll', 'upload'].includes(message.cmd)) {
    if (!isPublic((await describe(tabId)).url)) throw new Error('This page is blocked');
    const kind = { type: 'focus', key: 'guard', upload: null }[message.cmd] ?? (message.cmd === 'upload' ? null : message.cmd);
    const done = kind && await inPage(tabId, injectedAct, { kind, ref: message.ref, direction: message.direction, amount: message.amount });
    if (done?.error) throw new Error(done.error);
    if (message.cmd === 'type') await debugging(tabId, (send) => typeText(send, message.text, message.submit));
    if (message.cmd === 'key') {
      if (/^(ctrl|control|meta|cmd)\+v$/i.test(message.key)) throw new Error('Paste is not available. Use browser_type.');
      await debugging(tabId, (send) => pressKey(send, message.key));
    }
    if (message.cmd === 'upload') await debugging(tabId, (send, chooser) => upload(send, chooser, message.ref, message.path));
    await settle(tabId);
  } else if (message.cmd !== 'read') throw new Error('Unknown command');
  await stillShared();
  const tab = await describe(tabId);
  if (!isPublic(tab.url)) throw new Error('The page led to a blocked address');
  let page;
  try {
    page = await inPage(tabId, injectedSnapshot, { from: message.from || 0 });
  } catch {
    throw new Error('The page could not be read. It may be blocked, still loading, or a browser page.');
  }
  await stillShared();
  await sendTab();
  return { ...tab, ...page };
}

// ---- Pairing ----
async function pair(port, code) {
  await chrome.storage.local.set({ port, error: '' });
  return new Promise((done) => {
    const once = new WebSocket(address(port));
    let paired = false;
    once.onopen = () => once.send(JSON.stringify({ type: 'pair', code }));
    once.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.type !== 'paired') return;
      paired = true;
      void chrome.storage.local.set({ token: message.token }).then(() => done({ ok: true }));
    };
    once.onclose = (event) => {
      if (!paired) done({ ok: false, error: event.code === 4003 ? 'That code is wrong or has expired. Get a new one in the app.' : NO_APP });
    };
  });
}

async function status() {
  const { port, token, error } = await saved();
  const tabId = await shared();
  return { port, paired: !!token, error, connected, tab: tabId === null ? null : { id: tabId, ...(await describe(tabId)) } };
}

// Only this extension's own pages can send these.
chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  const actions = {
    status,
    pair: () => pair(message.port, message.code),
    share: () => share(message.tabId),
    stop,
    forget: async () => {
      await stop();
      await chrome.storage.local.remove('token');
    },
    port: async () => {
      await chrome.storage.local.set({ port: message.port });
      disconnect();
      await connect();
    },
  };
  if (!Object.hasOwn(actions, message.type)) return false;
  void Promise.resolve(actions[message.type]()).then(reply, (error) => reply({ ok: false, error: String(error?.message || error) }));
  return true;
});

// The permission question can close the popup, so sharing is finished here.
chrome.permissions.onAdded.addListener(async () => {
  const { pending } = await chrome.storage.session.get('pending');
  if (pending !== undefined) await share(pending);
});

chrome.tabs.onRemoved.addListener(async (tabId) => tabId === (await shared()) && unshare());
chrome.tabs.onReplaced.addListener(async (_added, removed) => removed === (await shared()) && unshare());
chrome.tabs.onUpdated.addListener(async (tabId, change) => {
  if (tabId !== (await shared())) return;
  if (change.status === 'complete') await mark(tabId, true);
  if (change.status === 'complete' || change.title) await sendTab();
});
chrome.alarms.onAlarm.addListener(() => void connect());

// A service worker that slept, or an app that restarted: pick the shared tab up again.
void connect();
