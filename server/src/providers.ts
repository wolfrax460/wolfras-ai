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

  async add(input: unknown, fetcher: typeof fetch = fetch): Promise<Provider> {
    const { name, baseUrl, apiKey, models } = (input ?? {}) as Record<string, unknown>;
    if (typeof name !== 'string' || !/^[\w.-]{1,30}$/.test(name)) throw new BadRequest('Name: letters, numbers, dot or dash');
    const url = typeof baseUrl === 'string' && URL.canParse(baseUrl) ? new URL(baseUrl) : null;
    // Plain http is safe only when the key never leaves this computer.
    const local = !!url && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (typeof baseUrl !== 'string' || !url || !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) {
      throw new BadRequest('The base URL must start with https:// (http:// only for localhost)');
    }
    if (typeof apiKey !== 'string' || (!local && !apiKey.trim())) throw new BadRequest('An API key is required');
    const base = baseUrl.replace(/\/+$/, '');
    let ids = Array.isArray(models) ? models.filter((m): m is string => typeof m === 'string' && !!m.trim()).map((m) => m.trim()) : [];
    if (!ids.length) {
      // No list given: ask the provider.
      const res = await fetcher(`${base}/models`, { headers: listHeaders(base, apiKey.trim()), signal: AbortSignal.timeout(15_000) }).catch(() => null);
      const data = res?.ok ? ((await res.json().catch(() => null)) as { data?: { id?: string }[] } | null) : null;
      ids = (data?.data ?? []).flatMap((m) => (m.id ? [m.id] : []));
      if (!ids.length) throw new BadRequest('Could not list the models. Check the URL and key, or type the model names yourself.');
    }
    const provider = { name, baseUrl: base, apiKey: apiKey.trim(), models: ids.slice(0, 200) };
    this.save([...this.list().filter((p) => p.name !== name), provider]);
    return provider;
  }

  remove(name: string): void {
    this.save(this.list().filter((p) => p.name !== name));
  }
}
