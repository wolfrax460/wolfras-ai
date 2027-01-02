/** Display names for identifiers like "Qwen/Qwen3-8B-GGUF:Q4_K_M". */

export function parseModel(id: string) {
  const [path = id, quant = ''] = id.split(':');
  const slash = path.lastIndexOf('/');
  const org = slash > 0 ? path.slice(0, slash) : '';
  const name = path.slice(slash + 1).replace(/\.gguf$/i, '').replace(/[-_]GGUF$/i, '');
  return { org, name, quant };
}

export function modelName(id: string, style: 'short' | 'detailed' | 'raw'): string {
  if (style === 'raw') return id;
  const { org, name, quant } = parseModel(id);
  return style === 'short' ? name : [org && `${org} /`, name, quant && `· ${quant}`].filter(Boolean).join(' ');
}

const PROVIDERS: Record<string, string> = { nvidia: 'NVIDIA', openai: 'OpenAI', openrouter: 'OpenRouter' };
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "nvidia::qwen/qwen4-35b-a3b" reads as "Qwen4 35b a3b" with the size in capitals and the provider after it. */
export function friendlyExternal(id: string): string {
  const [provider = '', model] = id.split('::');
  if (!model) return id;
  const words = model.slice(model.lastIndexOf('/') + 1).split(/[-_]/).map((w) => (/^\d+(\.\d+)?[bkm]$/i.test(w) ? w.toUpperCase() : capital(w)));
  return `${words.join(' ')} (${PROVIDERS[provider.toLowerCase()] ?? capital(provider)})`;
}

export function familyOf(id: string): string {
  const head = /^[A-Za-z]+/.exec(parseModel(id).name)?.[0] ?? 'Other';
  return head.charAt(0).toUpperCase() + head.slice(1);
}

export function groupModels<T extends { id: string }>(models: T[], grouped: boolean): [string, T[]][] {
  if (!grouped) return [['', models]];
  const groups = new Map<string, T[]>();
  for (const m of models) groups.set(familyOf(m.id), [...(groups.get(familyOf(m.id)) ?? []), m]);
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
}
