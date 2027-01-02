import { DEFAULT_ACCENT, isHex } from './accent';
import type { McpServer, Settings } from './types';

export const DEFAULTS: Settings = {
  theme: 'dark',
  accent: DEFAULT_ACCENT,
  uiScale: 1,
  sendOnEnter: true,
  showStats: true,
  apiKey: '',
  systemMessage: '',
  conversationTabs: false,
  pdfAsImage: true,
  pdfDpi: 108,
  showWork: false,
  disableAutoScroll: false,
  titleMode: 'firstLine',
  hfSearch: false,
  modelNames: 'short',
  groupByFamily: true,
  showCapabilities: false,
  toolsEnabled: true,
  mcpServers: [],
  transcribe: true,
  voiceTyping: true,
  boostQuiet: true,
  noiseSuppression: false,
  echoCancellation: false,
  autoGain: false,
  prefillCache: false,
  customJson: '',
  customCss: '',
  thinking: 'max',
  agentTools: true,
  externalModel: '',
  permissionMode: 'ask',
};

const CHOICES: Partial<Record<keyof Settings, string[]>> = {
  theme: ['system', 'light', 'dark'],
  permissionMode: ['ask', 'edits', 'auto', 'plan', 'bypass'],
  titleMode: ['firstLine', 'llm'],
  modelNames: ['short', 'detailed', 'raw'],
  thinking: ['off', 'low', 'medium', 'high', 'max'],
};

const isServer = (s: unknown): s is McpServer => {
  const v = s as McpServer;
  if (!v || ![v.id, v.name, v.url, v.token].every((x) => typeof x === 'string') || typeof v.enabled !== 'boolean') return false;
  if (v.command !== undefined && typeof v.command !== 'string') return false;
  if (v.args !== undefined && !(Array.isArray(v.args) && v.args.every((a) => typeof a === 'string'))) return false;
  return true;
};

/** Keeps only known settings of the right type, so stored or imported data cannot break the app. */
export function sanitizeSettings(input: unknown, base: Settings = DEFAULTS): Settings {
  const out: Record<string, unknown> = { ...base };
  if (typeof input !== 'object' || input === null) return out as unknown as Settings;
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    const value = (input as Record<string, unknown>)[key];
    if (value === undefined) continue;
    if (key === 'mcpServers') {
      if (Array.isArray(value)) out[key] = value.filter(isServer);
    } else if (typeof value === typeof fallback) {
      const choices = CHOICES[key as keyof Settings];
      if (!choices || choices.includes(value as string)) out[key] = value;
    }
  }
  if (!isHex(out.accent as string)) out.accent = DEFAULT_ACCENT;
  out.pdfDpi = Math.min(300, Math.max(36, Math.round(out.pdfDpi as number) || 108));
  out.uiScale = Math.min(1.6, Math.max(0.8, (out.uiScale as number) || 1));
  return out as unknown as Settings;
}

/** Returns an error message, or null when the custom JSON is usable. */
export function customJsonError(text: string): string | null {
  if (!text.trim()) return null;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? null : 'Must be a JSON object, like {"temperature": 0.7}';
  } catch (error) {
    return (error as Error).message;
  }
}
