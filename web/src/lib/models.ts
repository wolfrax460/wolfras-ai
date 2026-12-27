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
