import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { loadSettings } from './lib/db';
import { DEFAULTS } from './lib/settings';
import './styles.css';

const settings = await loadSettings().catch(() => DEFAULTS);
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App initial={settings} />
  </StrictMode>,
);
