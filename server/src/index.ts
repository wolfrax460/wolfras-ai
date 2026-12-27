import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { KeyStore } from './keys.js';
import { appUrl, localKey, openApp } from './launch.js';

const config = loadConfig();
const llamaHost = new URL(config.llamaUrl).hostname;
if (!['127.0.0.1', 'localhost', '[::1]'].includes(llamaHost)) {
  console.warn('WARNING: LLAMA_URL is not on this machine. llama-server should never be exposed to a network.');
}
const openWindow = process.env.OPEN_APP === 'true';
if (!openWindow && !new KeyStore(config.dataDir).list().some((k) => !k.revokedAt)) {
  console.warn('No API keys yet. Create one: npm run keys -- create admin --admin');
}

const app = buildApp(config);
try {
  await app.listen({ host: config.host, port: config.port });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
  console.error(`Port ${config.port} is in use: Wolfras AI (or another program) is already running. Close that window first.`);
  process.exit(1);
}
console.log(`Wolfras AI on http://${config.host}:${config.port}`);
// Only after the port is ours, so a second start cannot sign out the first.
if (openWindow) openApp(appUrl(config.port, localKey(config.dataDir)), config.dataDir);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close().then(() => process.exit(0)));
}
