import { resolve } from 'node:path';

export interface Config {
  host: string;
  port: number;
  llamaUrl: string;
  llamaApiKey: string;
  /** Empty when no speech-to-text engine was found; voice typing stays off rather than pretend it works. */
  whisperUrl: string;
  dataDir: string;
  webDir: string;
  trustProxy: boolean;
  rateLimitPerMinute: number;
  authFailuresPerMinute: number;
  maxBodyBytes: number;
  maxTokens: number;
  maxMessages: number;
  concurrency: number;
  queueSize: number;
  queuePerKey: number;
  requestTimeoutMs: number;
  keepAliveMs: number;
  agentEnabled: boolean;
  workspaceDir: string;
  browserHeadless: boolean;
  browserPath: string;
  tavilyKey: string;
  braveKey: string;
  rootDir: string;
  allowHostShell: boolean;
  commandTimeoutSeconds: number;
  /** The offline model stays out of memory until the admin turns it on. */
  modelOnDemand: boolean;
}

function int(value: string | undefined, fallback: number, min = 1): number {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isInteger(n) && n >= min ? n : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // The owner's own app: many chats and long tool loops are normal, so the limits for shared servers are far off.
  const own = env.OPEN_APP === 'true';
  // Relative paths are resolved from the repository root, wherever npm runs the script.
  const root = resolve(import.meta.dirname, '../..');
  return {
    host: env.HOST || '127.0.0.1',
    port: int(env.PORT, 3000, 0),
    llamaUrl: (env.LLAMA_URL || 'http://127.0.0.1:8080').replace(/\/+$/, ''),
    llamaApiKey: env.LLAMA_API_KEY || '',
    whisperUrl: (env.WHISPER_URL || '').replace(/\/+$/, ''),
    dataDir: resolve(root, env.DATA_DIR || 'data'),
    webDir: resolve(root, 'web/dist'),
    trustProxy: env.TRUST_PROXY === 'true',
    // A .env copied from the server example must not throttle the owner's own app.
    rateLimitPerMinute: own ? 1_000_000 : int(env.RATE_LIMIT_PER_MINUTE, 60),
    authFailuresPerMinute: int(env.AUTH_FAILURES_PER_MINUTE, 10),
    maxBodyBytes: int(env.MAX_BODY_MB, 25) * 1024 * 1024,
    maxTokens: int(env.MAX_TOKENS, 8192),
    maxMessages: own ? 100_000 : int(env.MAX_MESSAGES, 400),
    concurrency: int(env.CONCURRENCY, 1),
    queueSize: own ? 100 : int(env.QUEUE_SIZE, 8, 0),
    queuePerKey: own ? 100 : int(env.QUEUE_PER_KEY, 2),
    requestTimeoutMs: int(env.REQUEST_TIMEOUT_SECONDS, 1800) * 1000,
    keepAliveMs: int(env.KEEPALIVE_MS, 15_000),
    agentEnabled: env.AGENT_ENABLED !== 'false',
    workspaceDir: resolve(root, env.WORKSPACE_DIR || resolve(root, env.DATA_DIR || 'data', 'workspace')),
    browserHeadless: env.BROWSER_HEADLESS !== 'false',
    browserPath: env.BROWSER_PATH || '',
    tavilyKey: env.TAVILY_API_KEY || '',
    braveKey: env.BRAVE_API_KEY || '',
    rootDir: root,
    allowHostShell: env.ALLOW_HOST_SHELL === 'true',
    // The launcher sets OPEN_APP, so on a flash disk this is the default. A hosted server loads as before.
    modelOnDemand: (env.MODEL_ON_DEMAND || env.OPEN_APP) === 'true',
    commandTimeoutSeconds: int(env.COMMAND_TIMEOUT_SECONDS, 120),
  };
}
