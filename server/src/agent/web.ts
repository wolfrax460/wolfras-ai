/** Search and page reading. Every connection goes through the public-addresses-only fetch. */
import { safeFetch } from '../safefetch.js';
import { ToolError } from './workspace.js';

/** Tests replace this: the real one refuses local addresses. */
export const net = { fetch: safeFetch };

const LIMIT = 6000;
const AGENT = 'Mozilla/5.0 (compatible; WolfrasAI/1.0)';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s: string) =>
  s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, code: string) => {
    if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? all;
    const n = code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
  });

export const htmlToText = (html: string) =>
  decode(
    html
      .replace(/<(script|style|noscript|svg|head)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<\/(p|div|li|tr|h[1-6]|section|article)>|<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();

export async function request(method: string, url: string, headers: Record<string, string> = {}, body?: string): Promise<string> {
  let target = url;
  let res: Response | undefined;
  // Redirects are followed one at a time, so each address is checked again.
  for (let hop = 0; hop < 6; hop++) {
    res = await net.fetch(target, {
      method,
      headers: { 'user-agent': AGENT, ...headers },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
      allowRedirect: true,
    } as RequestInit);
    const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!next) break;
    if (method !== 'GET') return `The server answered ${res.status} and redirects to ${new URL(next, target).href}`;
    target = new URL(next, target).href;
  }
  const type = res!.headers.get('content-type') ?? '';
  if (!/text|json|xml|javascript|^$/.test(type)) return `${res!.status} ${target}\n(${type} content, not shown)`;
  const raw = await res!.text();
  const text = type.includes('html') ? htmlToText(raw) : raw;
  return `${res!.status} ${target}\n\n${text.slice(0, LIMIT)}${text.length > LIMIT ? '\n[cut]' : ''}`;
}

export interface SearchKeys {
  tavily?: string;
  brave?: string;
}

type Hit = { title: string; url: string; snippet: string };

const list = (hits: Hit[]) =>
  hits.slice(0, 8).map((h, i) => `${i + 1}. ${h.title}\n${h.url}\n${h.snippet.slice(0, 300)}`).join('\n\n') || 'No results';

export function parseDuckDuckGo(html: string): Hit[] {
  return html
    .split(/class="result__title"/)
    .slice(1)
    .flatMap((block) => {
      const link = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
      if (!link) return [];
      let url = decode(link[1]!);
      const wrapped = /[?&]uddg=([^&]+)/.exec(url);
      if (wrapped) url = decodeURIComponent(wrapped[1]!);
      if (url.includes('duckduckgo.com/y.js')) return []; // adverts
      const snippet = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/.exec(block)?.[1] ?? '';
      return [{ title: htmlToText(link[2]!), url, snippet: htmlToText(snippet) }];
    });
}

/** Uses Tavily or Brave when a key is set; otherwise DuckDuckGo's page, which needs none. */
export async function search(query: string, keys: SearchKeys): Promise<string> {
  if (!query.trim()) throw new ToolError('Empty query');
  const signal = AbortSignal.timeout(20_000);
  if (keys.tavily) {
    const res = await net.fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${keys.tavily}` },
      body: JSON.stringify({ query, max_results: 8 }),
      signal,
    });
    if (!res.ok) throw new ToolError(`Tavily answered ${res.status}`);
    const data = (await res.json()) as { results?: { title: string; url: string; content: string }[] };
    return list((data.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.content })));
  }
  if (keys.brave) {
    const res = await net.fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}`, {
      headers: { 'x-subscription-token': keys.brave, accept: 'application/json' },
      signal,
    });
    if (!res.ok) throw new ToolError(`Brave answered ${res.status}`);
    const data = (await res.json()) as { web?: { results?: { title: string; url: string; description: string }[] } };
    return list((data.web?.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.description })));
  }
  const res = await net.fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    headers: { 'user-agent': AGENT },
    signal,
  });
  const hits = parseDuckDuckGo(await res.text());
  if (!hits.length && res.status !== 200) {
    throw new ToolError('DuckDuckGo refused the search. Add TAVILY_API_KEY or BRAVE_API_KEY to .env for reliable search.');
  }
  return list(hits);
}
