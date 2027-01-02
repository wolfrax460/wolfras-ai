const $ = (id) => document.getElementById(id);
const send = (message) => chrome.runtime.sendMessage(message);
const ALL = { origins: ['<all_urls>'] };

let active = null;
let tabShared = null;

async function show() {
  const state = await send({ type: 'status' });
  tabShared = state.tab;
  $('state').textContent = !state.paired ? 'Not paired' : !state.tab ? 'Not sharing a tab' : state.connected ? 'Sharing, connected' : 'Sharing, not connected';
  $('tab').textContent = state.tab ? `Shared tab: ${state.tab.title || state.tab.url}` : '';
  $('pairing').hidden = state.paired;
  $('sharing').hidden = !state.paired;
  $('share').hidden = !!state.tab && state.tab.id === active;
  $('goto').hidden = !state.tab || state.tab.id === active;
  $('stop').hidden = !state.tab;
  $('error').textContent = state.error;
  if (document.activeElement !== $('port')) $('port').value = state.port;
}

const port = () => Number($('port').value) || 3000;

// Asking must be the first thing a click does, or the browser refuses.
$('pair').onclick = async () => {
  if (!(await chrome.permissions.request(ALL))) return ($('error').textContent = 'Site access is needed to use a tab.');
  const result = await send({ type: 'pair', port: port(), code: $('code').value.trim() });
  await show();
  if (!result.ok) $('error').textContent = result.error;
};

$('share').onclick = async () => {
  // Noted first: the permission question may close this popup, and the background then finishes.
  void chrome.storage.session.set({ pending: active });
  if (!(await chrome.permissions.request(ALL))) return ($('error').textContent = 'Site access is needed to use a tab.');
  await send({ type: 'share', tabId: active });
  await show();
};

$('goto').onclick = async () => {
  const tab = await chrome.tabs.update(tabShared.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
};
$('stop').onclick = () => send({ type: 'stop' }).then(show);
$('forget').onclick = () => send({ type: 'forget' }).then(show);
$('port').onchange = () => send({ type: 'port', port: port() }).then(show);

void chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  active = tab?.id ?? null;
  void show();
  setInterval(show, 1000);
});
