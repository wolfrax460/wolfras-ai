/* Wolfras AI on the phone. Everything from the computer is put on the page as text, never as HTML. */
'use strict';

const $ = (id) => document.getElementById(id);
const store = {
  get: (key) => { try { return localStorage.getItem(key) ?? ''; } catch { return ''; } },
  set: (key, value) => { try { value ? localStorage.setItem(key, value) : localStorage.removeItem(key); } catch { /* Private mode: ask again next time. */ } },
};

const ICONS = {
  menu: 'M4 8h16M4 16h10', new: 'M12 20h9M16 4l4 4L8 20H4v-4z', send: 'M12 19V5M6 11l6-6 6 6', stop: 'M7 7h10v10H7z',
  chats: 'M4 5h16v11H9l-5 4z', tasks: 'M11 6h9M11 12h9M11 18h9M3 6l1.5 1.5L7 5M3 12l1.5 1.5L7 11M3 18l1.5 1.5L7 17',
  files: 'M3 6h6l2 2h10v11H3z', remote: 'M3 4h18v12H3zM8 20h8M12 16v4', file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  photo: 'M4 5h16v14H4z M9 10a1 1 0 100-2 1 1 0 000 2 M4 16l5-5 3 3 4-4 4 4', close: 'M6 6l12 12M18 6L6 18',
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props || {})) {
    if (name.startsWith('on')) el[name] = value;
    else if (value !== false && value != null) el.setAttribute(name, value === true ? '' : value);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}

let token = store.get('wolfras-phone');
let state = null;
let computer = '';
let rev = 0;
let tab = 'chats';
let offline = '';
let notice = '';
let folderPath = '';
let listing = null;
let opened = null;
let reading = null;
let attachedImage = null; // data URL of a photo waiting to be sent

const theme = () => store.get('wolfras-theme') || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
function applyTheme() {
  document.documentElement.dataset.theme = theme();
  for (const [name, value] of Object.entries(state?.accent ?? {})) document.documentElement.style.setProperty(name, value);
}

async function api(path, options = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (options.body) headers['content-type'] = 'application/json';
  const res = await fetch(path, { ...options, headers, body: options.body && JSON.stringify(options.body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `The server answered ${res.status}`), { status: res.status });
  return data;
}

function signOut(why = '') {
  token = '';
  state = null;
  rev = 0;
  store.set('wolfras-phone', '');
  reading?.abort();
  $('shell').hidden = true;
  $('login').hidden = false;
  $('login-problem').textContent = why;
  hideSplash();
}

function hideSplash() {
  const el = $('splash');
  if (!el || el.hidden) return;
  el.classList.add('out');
  setTimeout(() => (el.hidden = true), 260);
}

/** Waits for the computer to change something, over and over, while the app is on screen. */
async function follow() {
  reading?.abort();
  const mine = (reading = new AbortController());
  while (token && !mine.signal.aborted && !document.hidden) {
    try {
      const data = await api(`/phone/state?rev=${rev}`, { signal: AbortSignal.any([mine.signal, AbortSignal.timeout(45_000)]) });
      rev = data.rev;
      computer = data.computer || computer;
      const changed = data.state !== undefined || offline;
      if (data.state !== undefined) {
        // Another chat has another folder: forget what was listed.
        const moved = state && data.state && state.open?.id !== data.state.open?.id;
        state = data.state;
        if (moved) (folderPath = ''), (listing = null), (opened = null);
        if (moved && tab === 'files') loadFiles('');
      }
      offline = '';
      if (changed) render();
    } catch (error) {
      if (mine.signal.aborted) return;
      if (error.status === 401) return signOut(error.message);
      offline = error.status ? error.message : 'No internet connection.';
      rev = 0;
      render();
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
}

/** Shrinks a photo in the browser before it goes anywhere. */
async function readImage(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.8);
}

function updatePreview() {
  const el = $('preview');
  el.hidden = !attachedImage;
  el.replaceChildren();
  if (!attachedImage) return;
  const img = new Image();
  img.src = attachedImage;
  img.alt = '';
  el.append(img, h('button', { type: 'button', 'aria-label': 'Remove photo', onclick: () => { attachedImage = null; updatePreview(); } }, icon('close')));
}

/** Asks the computer to do something. True when it did. */
async function command(body) {
  try {
    const result = await api('/phone/command', { method: 'POST', body });
    if (!result.ok) throw new Error(result.text);
    notice = '';
    return result;
  } catch (error) {
    if (error.status === 401) signOut(error.message);
    notice = error.message;
    render();
    return null;
  }
}

/** Plain text with ``` blocks set apart. */
function rich(text) {
  return text.split('```').map((part, i) => (i % 2 ? h('pre', null, part.replace(/^[\w+-]*\n/, '')) : part.trim() ? h('div', null, part.trim().replace(/\*\*([^*\n]+)\*\*/g, '$1')) : null));
}

const todoRows = (todos) => {
  const now = todos.findIndex((t) => !t.done);
  return todos.map((t, i) => h('div', { class: `todo ${t.done ? 'done' : i === now ? 'now' : ''}` }, h('b', null, t.done ? '✓ Done' : i === now ? 'Running' : 'Next'), h('span', null, t.task)));
};
const progress = (done, total) => h('span', { class: 'bar' }, h('span', { 'data-width': String(total ? Math.round((done / total) * 100) : 0) }));

function approvals() {
  return (state?.approvals ?? []).map((a) =>
    h('section', { class: 'card approval', 'aria-label': 'Permission request', 'data-key': a.id },
      h('strong', null, `Allow the AI to use ${a.name}?`),
      a.chat && h('span', { class: 'muted' }, `In the chat "${a.chat}"`),
      h('pre', null, a.detail),
      a.cut && h('span', { class: 'problem' }, 'Too long to show in full. Read it on the computer; from the phone you can only deny it.'),
      a.root && h('span', { class: 'problem' }, 'Runs as root: it can reach the whole computer.'),
      h('span', { class: 'muted' }, a.sandboxed ? 'Runs inside the sandbox.' : 'This acts on your computer or the internet.'),
      h('div', { class: 'row' },
        !a.cut && h('button', { class: 'primary', onclick: () => command({ type: 'approve', id: a.id, allowed: true }) }, 'Allow once'),
        h('button', { class: 'plain', onclick: () => command({ type: 'approve', id: a.id, allowed: false }) }, 'Deny'),
      ),
    ),
  );
}

function openFileFromChat(path) {
  closeOverlays();
  tab = 'files';
  render();
  void loadFile(path);
}

function chatView() {
  const open = state?.open;
  const items = (open?.items ?? []).map((m) =>
    m.kind === 'user' ? h('div', { class: 'user' }, m.text)
      : m.kind === 'text' ? h('div', { class: 'answer' }, rich(m.text))
        : m.kind === 'steps' && m.path
          ? h('button', { class: 'steps-line steps-link', onclick: () => openFileFromChat(m.path) }, m.text, h('span', { class: 'steps-link-hint' }, 'Open'))
          : h('div', { class: m.kind === 'steps' ? 'steps-line' : 'note' }, m.text),
  );
  if (!items.length) items.push(h('div', { class: 'hello' }, h('h1', null, 'Hello there'), h('p', { class: 'muted' }, state ? 'Write to the AI on your computer.' : 'Waiting for your computer…')));
  return [
    open?.todos?.length ? h('section', { class: 'card' }, todoRows(open.todos)) : null,
    ...items,
    open?.label ? h('div', { class: 'working', role: 'status' }, `${open.label}…`) : null,
    ...approvals(),
  ];
}

function tasksView() {
  const running = (state?.chats ?? []).filter((c) => c.running);
  return [
    ...approvals(),
    h('h2', null, running.length ? `${running.length} running` : 'Nothing is running'),
    ...running.map((c) =>
      h('section', { class: 'card', 'data-key': c.id },
        h('div', { class: 'row' }, h('strong', { class: 'grow' }, c.title), c.total ? h('span', null, `${c.done} / ${c.total}`) : null),
        h('span', { class: 'muted' }, c.label),
        c.total ? progress(c.done, c.total) : null,
        h('div', { class: 'row' },
          h('button', { class: 'plain', onclick: () => openChat(c.id) }, 'Open'),
          h('button', { class: 'danger', onclick: () => command({ type: 'stop', chat: c.id }) }, 'Stop'),
        ),
      ),
    ),
  ];
}

async function loadFiles(path) {
  const result = await command({ type: 'files', chat: state?.open?.id ?? null, path });
  if (!result) return;
  folderPath = path;
  opened = null;
  listing = JSON.parse(result.text);
  render();
}
async function loadFile(path) {
  const result = await command({ type: 'file', chat: state?.open?.id ?? null, path });
  if (!result) return;
  opened = { path, text: result.text };
  render();
}

function filesView() {
  if (opened) return [h('button', { class: 'plain', onclick: () => ((opened = null), render()) }, '← Back'), h('strong', null, opened.path), h('div', { class: 'card' }, h('pre', null, opened.text))];
  return [
    h('div', { class: 'muted' }, `${state?.folder || 'Working folder'}${folderPath ? ` / ${folderPath}` : ''}`),
    h('div', { class: 'row' }, folderPath ? h('button', { class: 'plain', onclick: () => loadFiles(folderPath.split('/').slice(0, -1).join('/')) }, '← Up') : null, h('button', { class: 'plain', onclick: () => loadFiles(folderPath) }, 'Refresh')),
    h('div', null,
      (listing ?? []).map((e) => {
        const path = folderPath ? `${folderPath}/${e.name}` : e.name;
        return h('button', { class: 'file', 'data-key': path, onclick: () => (e.dir ? loadFiles(path) : loadFile(path)) }, icon(e.dir ? 'files' : 'file'), h('span', null, e.name));
      }),
    ),
  ];
}

function remoteView() {
  return [
    h('section', { class: 'card' },
      h('strong', null, computer || 'Your computer'),
      h('span', { class: offline ? 'problem' : 'muted' }, offline || 'Connected. Wolfras AI is being controlled from this phone.'),
      state && h('span', { class: 'muted' }, `Model: ${state.modelLabel}`),
      state && h('span', { class: 'muted' }, `Permissions: ${state.modeLabel}. Change this on the computer.`),
      state && h('span', { class: 'muted' }, `Folder: ${state.folder || 'built-in workspace'}`),
    ),
    ...approvals(),
    h('button', { class: 'danger', onclick: () => command({ type: 'stopAll' }) }, 'Stop everything'),
    h('button', { class: 'plain', onclick: () => (store.set('wolfras-theme', theme() === 'dark' ? 'light' : 'dark'), applyTheme()) }, 'Light or dark'),
    h('button', { class: 'plain', onclick: () => signOut() }, 'Sign out on this phone'),
  ];
}

/** Changes only what differs, so a button is not replaced under the finger. */
function update(parent, next) {
  next.forEach((node, i) => {
    const old = parent.childNodes[i];
    if (!old) parent.append(node);
    else if (!old.isEqualNode(node)) {
      // The same kind of box is updated inside; anything else is swapped.
      if (old.nodeName === node.nodeName && node.childElementCount && !['BUTTON'].includes(node.nodeName) && old.dataset?.key === node.dataset?.key && old.className === node.className) update(old, [...node.childNodes]);
      else old.replaceWith(node);
    }
  });
  while (parent.childNodes.length > next.length) parent.lastChild.remove();
}

const VIEWS = { chats: chatView, tasks: tasksView, files: filesView, remote: remoteView };

function render() {
  if (!token) return;
  if (state) hideSplash();
  applyTheme();
  const view = $('view');
  const atBottom = view.scrollHeight - view.scrollTop - view.clientHeight < 60;
  const nodes = VIEWS[tab]().flat().filter(Boolean);
  // Set from here: the page's security rules allow no style written into the HTML.
  for (const node of nodes) for (const bar of node.querySelectorAll('[data-width]')) bar.style.width = `${bar.dataset.width}%`;
  update(view, nodes);
  if (tab === 'chats' && atBottom) view.scrollTop = view.scrollHeight;

  const open = state?.open;
  $('title').textContent = tab === 'chats' ? open?.title || 'New chat' : { tasks: 'Tasks', files: 'Files', remote: 'Remote control' }[tab];
  $('composer').hidden = tab !== 'chats';
  $('stop').hidden = !open?.running;
  $('queue').hidden = !open?.running;
  $('send').setAttribute('aria-label', open?.running ? 'Send now' : 'Send');
  $('model').textContent = state?.modelLabel || 'Model';

  const banner = $('banner');
  const text = offline || notice || (state?.bypass ? 'Bypass permissions is on: the AI acts without asking.' : '') || state?.problem || '';
  banner.hidden = !text;
  banner.textContent = text;
  banner.className = offline || notice || state?.bypass ? 'warn' : '';

  const badges = { tasks: (state?.chats ?? []).filter((c) => c.running).length, chats: state?.approvals?.length ?? 0 };
  update(document.querySelector('nav'), [['chats', 'Chats'], ['tasks', 'Tasks'], ['files', 'Files'], ['remote', 'Remote']].map(([id, label]) =>
      h('button', {
        'aria-current': tab === id ? 'true' : false,
        onclick: () => {
          tab = id;
          render();
          if (id === 'files') loadFiles(folderPath);
        },
      }, icon(id), label, badges[id] ? h('i', null, String(badges[id])) : null),
    ),
  );
  if (!$('drawer').hidden) recent();
}

function closeOverlays() {
  $('drawer').hidden = $('sheet').hidden = $('scrim').hidden = true;
}
async function openChat(id) {
  closeOverlays();
  tab = 'chats';
  folderPath = '';
  listing = null;
  opened = null;
  render();
  await command({ type: 'open', chat: id });
}
function when(ms) {
  if (!ms) return '';
  const mins = Math.round((Date.now() - ms) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return days < 7 ? `${days}d ago` : new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function recent() {
  const needle = $('search').value.trim().toLowerCase();
  $('recent').replaceChildren(
    ...(state?.chats ?? [])
      .filter((c) => !needle || c.title.toLowerCase().includes(needle))
      .map((c) => h('button', { class: 'recent-row', 'aria-current': c.id === state.open?.id ? 'true' : false, onclick: () => openChat(c.id) },
        h('span', { class: 'recent-title' }, c.running ? '● ' : '', c.title),
        h('span', { class: 'recent-meta' }, c.running ? (c.label || 'Working…') : when(c.updatedAt)),
      )),
  );
}

let sending = false;
async function sendMessage(queue) {
  const box = $('message');
  const text = box.value.trim();
  if ((!text && !attachedImage) || sending) return;
  sending = true;
  const image = attachedImage ? { mimeType: 'image/jpeg', data: attachedImage.split(',')[1] } : undefined;
  const sent = await command({ type: 'send', chat: state?.open?.id ?? null, text, queue, image });
  if (sent) {
    box.value = '';
    box.style.height = 'auto';
    attachedImage = null;
    updatePreview();
    notice = sent.text;
    render();
  }
  sending = false;
}

$('menu').append(icon('menu'));
$('new').append(icon('new'));
$('send').append(icon('send'));
$('stop').append(icon('stop'));
$('attach').append(icon('photo'));
$('menu').onclick = () => {
  $('drawer').hidden = $('scrim').hidden = false;
  recent();
};
$('scrim').onclick = closeOverlays;
$('search').oninput = recent;
$('new').onclick = () => openChat(null);
$('model').onclick = () => {
  $('sheet').replaceChildren(
    h('strong', null, 'Model on the computer'),
    ...(state?.models ?? []).map((m) => h('button', { 'aria-current': m.id === state.model ? 'true' : false, onclick: () => (closeOverlays(), command({ type: 'model', id: m.id })) }, m.label)),
  );
  $('sheet').hidden = $('scrim').hidden = false;
};
$('composer').onsubmit = (event) => {
  event.preventDefault();
  sendMessage(false);
};
$('queue').onclick = () => sendMessage(true);
$('attach').onclick = () => $('photo').click();
$('photo').onchange = async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    attachedImage = await readImage(file);
    updatePreview();
  } catch {
    notice = "Couldn't read that photo.";
    render();
  }
};
$('stop').onclick = () => command({ type: 'stop', chat: state?.open?.id ?? null });
$('message').oninput = (event) => {
  event.target.style.height = 'auto';
  event.target.style.height = `${event.target.scrollHeight}px`;
};

function start() {
  $('login').hidden = true;
  $('shell').hidden = false;
  render();
  follow();
  setTimeout(hideSplash, 4000);
}
$('login').onsubmit = async (event) => {
  event.preventDefault();
  $('login-problem').textContent = '';
  try {
    token = (await api('/phone/login', { method: 'POST', body: { password: $('password').value } })).token;
    store.set('wolfras-phone', token);
    $('password').value = '';
    start();
  } catch (error) {
    $('login-problem').textContent = error.message;
  }
};
// No polling while the phone is in the pocket; it catches up when opened.
document.addEventListener('visibilitychange', () => {
  if (!token) return;
  if (document.hidden) reading?.abort();
  else follow();
});

applyTheme();
if (token) start();
else {
  $('login').hidden = false;
  hideSplash();
}
