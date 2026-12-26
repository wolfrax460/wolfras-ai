import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { KeyStore } from './keys.js';

const config = loadConfig();
const llamaHost = new URL(config.llamaUrl).hostname;
if (!['127.0.0.1', 'localhost', '[::1]'].includes(llamaHost)) {
  console.warn('WARNING: LLAMA_URL is not on this machine. llama-server should never be exposed to a network.');
}
if (!new KeyStore(config.dataDir).list().some((k) => !k.revokedAt)) {
  console.warn('No API keys yet. Create one: npm run keys -- create admin --admin');
}

const app = buildApp(config);
await app.listen({ host: config.host, port: config.port });
console.log(`Wolfras AI on http://${config.host}:${config.port}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close().then(() => process.exit(0)));
}
