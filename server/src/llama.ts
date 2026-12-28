/** Everything the backend asks llama-server, in single-model or router mode. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.js';

export interface ModelEntry {
  id: string;
  status: string;
  vision: boolean;
  audio: boolean;
  progress: number | null;
  active: boolean;
}

export interface Capabilities {
  vision: boolean;
  audio: boolean;
  reasoning: boolean;
  tools: boolean;
  contextSize: number | null;
}

interface RawModel {
  id: string;
  status?: { value?: string; failed?: boolean; progress?: Record<string, { done?: number; total?: number }> };
  architecture?: { input_modalities?: string[] };
}

interface RawProps {
  chat_template?: string;
  chat_template_caps?: { supports_tools?: boolean; supports_tool_calls?: boolean; reasoning_effort_levels?: string[] };
  modalities?: { vision?: boolean; audio?: boolean };
  default_generation_settings?: { n_ctx?: number };
}

/** The model is still being read into memory. */
export class ModelLoading extends Error {}

export const MODEL_OFF = 'The offline model is off. Turn it on in Settings, Models, or pick an outside model.';

export class Llama {
  private activeFile: string;
  /** Off means nothing is sent that would make llama-server load a model. Not saved: every start begins the same. */
  enabled: boolean;

  constructor(private readonly config: Config) {
    this.activeFile = join(config.dataDir, 'active-model.json');
    this.enabled = !config.modelOnDemand;
  }

  fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.config.llamaApiKey) headers.set('authorization', `Bearer ${this.config.llamaApiKey}`);
    if (init.body) headers.set('content-type', 'application/json');
    return fetch(this.config.llamaUrl + path, { ...init, headers });
  }

  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await this.fetch(path, { signal: AbortSignal.timeout(10_000), ...init });
    if (!res.ok) throw new Error(`llama-server answered ${res.status}`);
    return (await res.json()) as T;
  }

  async healthy(): Promise<boolean> {
    try {
      const res = await this.fetch('/health', { signal: AbortSignal.timeout(3000) });
      return res.ok;
    } catch {
      return false;
    }
  }

  private savedModel(): string | null {
    try {
      return (JSON.parse(readFileSync(this.activeFile, 'utf8')) as { model?: string }).model ?? null;
    } catch {
      return null;
    }
  }

  setActive(model: string): void {
    mkdirSync(this.config.dataDir, { recursive: true });
    writeFileSync(this.activeFile, JSON.stringify({ model }));
  }

  /** Router mode reports a status for every model; single-model mode does not. */
  private async raw(): Promise<{ router: boolean; data: RawModel[] }> {
    const { data = [] } = await this.json<{ data?: RawModel[] }>('/models');
    return { router: data.some((m) => m.status !== undefined), data };
  }

  private pick(data: RawModel[]): string | null {
    const saved = this.savedModel();
    if (saved && data.some((m) => m.id === saved)) return saved;
    const ready = data.find((m) => m.status?.value === 'loaded' || m.status?.value === 'sleeping');
    return (ready ?? data[0])?.id ?? null;
  }

  /** The model name to send upstream, or null when llama-server serves exactly one model. */
  async activeModel(): Promise<string | null> {
    const { router, data } = await this.raw();
    return router ? this.pick(data) : null;
  }

  /** On: the next capabilities() starts the load. Off: every loaded model leaves memory. */
  async setEnabled(on: boolean): Promise<void> {
    this.enabled = on;
    if (on) return;
    const { router, data } = await this.raw();
    if (!router) return;
    for (const m of data) {
      if (m.status?.value && m.status.value !== 'unloaded') await this.manage('POST', '/models/unload', { model: m.id });
    }
  }

  /** A single-model llama-server already has its model in memory, so there is nothing to hold back. */
  async switchable(): Promise<boolean> {
    return (await this.raw()).router;
  }

  async listModels(): Promise<{ router: boolean; models: ModelEntry[] }> {
    const { router, data } = await this.raw();
    const active = router ? this.pick(data) : (data[0]?.id ?? null);
    const models = data.map((m) => {
      const parts = Object.values(m.status?.progress ?? {});
      const total = parts.reduce((s, p) => s + (p.total ?? 0), 0);
      const done = parts.reduce((s, p) => s + (p.done ?? 0), 0);
      const inputs = m.architecture?.input_modalities ?? [];
      return {
        id: m.id,
        status: m.status?.value ?? 'loaded',
        vision: inputs.includes('image'),
        audio: inputs.includes('audio'),
        progress: total ? done / total : null,
        active: m.id === active,
      };
    });
    return { router, models };
  }

  /**
   * In router mode /props would wait until the model has loaded, which takes minutes from a flash disk.
   * So an unready model only gets its load started, and the caller is told to ask again.
   */
  private async readyModel(): Promise<string | null> {
    const { router, data } = await this.raw();
    if (!router) return null;
    const id = this.pick(data);
    const status = data.find((m) => m.id === id)?.status;
    if (!id || status?.value === 'loaded' || status?.value === 'sleeping') return id;
    if (status?.failed) throw new Error('The model failed to load');
    if (status?.value !== 'loading') await this.manage('POST', '/models/load', { model: id }).catch(() => {});
    throw new ModelLoading();
  }

  async capabilities(): Promise<Capabilities> {
    const model = await this.readyModel();
    const query = model ? `?model=${encodeURIComponent(model)}` : '';
    const props = await this.json<RawProps>(`/props${query}`, { signal: AbortSignal.timeout(120_000) });
    const template = props.chat_template ?? '';
    const caps = props.chat_template_caps ?? {};
    return {
      vision: props.modalities?.vision === true,
      audio: props.modalities?.audio === true,
      reasoning: /enable_thinking|<think>|reasoning_effort/.test(template) || !!caps.reasoning_effort_levels?.length,
      tools: caps.supports_tools === true || caps.supports_tool_calls === true,
      contextSize: props.default_generation_settings?.n_ctx ?? null,
    };
  }

  async manage(method: 'POST' | 'DELETE', path: string, body?: object): Promise<void> {
    const res = await this.fetch(path, {
      method,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      // Only the admin sees this, so the original message is useful.
      throw new Error(data?.error?.message ?? `llama-server answered ${res.status}. Model management needs router mode.`);
    }
  }
}
