/** Outside OpenAI-compatible APIs the admin has added. Their keys stay on the server. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequest } from './chat.js';

export interface Provider {
  name: string;
  baseUrl: string;
  apiKey: string;
  models: string[];
}

export const SEPARATOR = '::';

const host = (baseUrl: string) => new URL(baseUrl).hostname;

/** Listing models on Anthropic is its own API, which signs in differently from the OpenAI-style chat. */
export const listHeaders = (baseUrl: string, apiKey: string): Record<string, string> =>
  host(baseUrl) === 'api.anthropic.com'
    ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
    : { authorization: `Bearer ${apiKey}` };

/** Removes or renames the settings a provider would refuse the whole request over. */
export function adjustFor(baseUrl: string, body: Record<string, unknown>): Record<string, unknown> {
  const out = { ...body };
  if (host(baseUrl) === 'api.anthropic.com') {
    // Newer Claude models answer 400 to sampling settings.
    delete out.temperature;
    delete out.top_p;
  }
  if (host(baseUrl) === 'api.openai.com' && out.max_tokens !== undefined) {
    out.max_completion_tokens = out.max_tokens;
    delete out.max_tokens;
  }
  return out;
}

const MAX_MODELS = 1000;

function checkTarget(baseUrl: unknown, apiKey: unknown): { base: string; key: string } {
  const text = typeof baseUrl === 'string' ? baseUrl.trim() : '';
  const url = URL.canParse(text) ? new URL(text) : null;
  // Plain http is safe only when the key never leaves this computer.
  const local = !!url && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (!url || !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) {
    throw new BadRequest('The base URL must start with https:// (http:// only for localhost)');
  }
  if (typeof apiKey !== 'string' || (!local && !apiKey.trim())) throw new BadRequest('An API key is required');
  return { base: text.replace(/\/+$/, ''), key: apiKey.trim() };
}

/** Says what went wrong in words that point to the field to fix. */
async function fetchModels(base: string, key: string, fetcher: typeof fetch): Promise<string[]> {
  const typed = 'You can also type the model names yourself.';
  let res: Response;
  try {
    res = await fetcher(`${base}/models`, { headers: listHeaders(base, key), redirect: 'error', signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new BadRequest(`Could not reach ${new URL(base).host}. Check the base URL and your internet connection.`);
  }
  if (res.status === 401 || res.status === 403) throw new BadRequest(`The provider refused the API key (${res.status}).`);
  if (res.status === 404) throw new BadRequest(`No model list at ${base}/models. Check that the base URL is right; many end in /v1. ${typed}`);
  if (!res.ok) throw new BadRequest(`The provider answered ${res.status} to the model list. ${typed}`);
  const data = (await res.json().catch(() => null)) as unknown;
  const rows = Array.isArray(data) ? data : ((data as { data?: unknown; models?: unknown } | null)?.data ?? (data as { models?: unknown } | null)?.models);
  const ids = (Array.isArray(rows) ? (rows as ({ id?: unknown; name?: unknown } | string)[]) : []).flatMap((m) => {
    const id = typeof m === 'string' ? m : (m?.id ?? m?.name);
    return typeof id === 'string' && id ? [id] : [];
  });
  if (!ids.length) throw new BadRequest(`The provider sent no models. ${typed}`);
  return [...new Set(ids)].sort().slice(0, MAX_MODELS);
}

export class ProviderStore {
  private readonly file: string;

  constructor(private readonly dir: string) {
    this.file = join(dir, 'providers.json');
  }

  list(): Provider[] {
    try {
      return JSON.parse(readFileSync(this.file, 'utf8')) as Provider[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  private save(providers: Provider[]): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileSync(this.file, JSON.stringify(providers, null, 2), { mode: 0o600 });
  }

  /** Model ids as the interface sees them: "provider::model". */
  modelIds(): string[] {
    return this.list().flatMap((p) => p.models.map((m) => `${p.name}${SEPARATOR}${m}`));
  }

  find(id: string): { provider: Provider; model: string } | undefined {
    const at = id.indexOf(SEPARATOR);
    const provider = this.list().find((p) => p.name === id.slice(0, at));
    const model = id.slice(at + SEPARATOR.length);
    return at > 0 && provider?.models.includes(model) ? { provider, model } : undefined;
  }

  /**
   * The models a provider offers. With a saved provider's name, its own URL and key are used,
   * so a stored key can never be sent to an address typed into the request.
   */
  async available(input: unknown, fetcher: typeof fetch = fetch): Promise<string[]> {
    const { name, baseUrl, apiKey } = (input ?? {}) as Record<string, unknown>;
    if (typeof name === 'string' && baseUrl === undefined) {
      const saved = this.list().find((p) => p.name === name);
      if (!saved) throw new BadRequest('That provider is not set up');
      return fetchModels(saved.baseUrl, saved.apiKey, fetcher);
    }
    const target = checkTarget(baseUrl, apiKey);
    return fetchModels(target.base, target.key, fetcher);
  }

  async add(input: unknown, fetcher: typeof fetch = fetch): Promise<Provider> {
    const { name, baseUrl, apiKey, models } = (input ?? {}) as Record<string, unknown>;
    // Spaces and odd characters, often invisible ones from copying, become dashes.
    const clean = typeof name === 'string' ? name.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) : '';
    if (!clean) throw new BadRequest('Give the provider a name');
    const saved = this.list().find((p) => p.name === clean);
    // Changing the model list of a saved provider does not need its key typed again.
    const keep = !!saved && !apiKey && (baseUrl === undefined || baseUrl === saved.baseUrl);
    const target = keep ? { base: saved.baseUrl, key: saved.apiKey } : checkTarget(baseUrl, apiKey);
    let ids = Array.isArray(models) ? models.filter((m): m is string => typeof m === 'string' && !!m.trim()).map((m) => m.trim()) : [];
    if (!ids.length) ids = await fetchModels(target.base, target.key, fetcher);
    const provider = { name: clean, baseUrl: target.base, apiKey: target.key, models: [...new Set(ids)].slice(0, MAX_MODELS) };
    this.save([...this.list().filter((p) => p.name !== clean), provider]);
    return provider;
  }

  remove(name: string): void {
    this.save(this.list().filter((p) => p.name !== name));
  }
}
