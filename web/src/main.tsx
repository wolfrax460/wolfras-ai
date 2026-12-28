import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { loadSettings, storeSettings } from './lib/db';
import { DEFAULTS } from './lib/settings';
import './styles.css';

if (window.wolfrasDesktop) {
  const desktop = window.wolfrasDesktop;
  window.confirm = (message = '') => desktop.confirm(message);
  window.alert = (message = '') => desktop.alert(String(message));
}

let settings = await loadSettings().catch(() => DEFAULTS);

// The launcher passes a key after "#". Keep it, then take it out of the address bar.
const given = new URLSearchParams(location.hash.slice(1)).get('key');
if (given) {
  settings = { ...settings, apiKey: given };
  await storeSettings(settings).catch(() => {});
  history.replaceState(null, '', location.pathname);
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App initial={settings} />
  </StrictMode>,
);
