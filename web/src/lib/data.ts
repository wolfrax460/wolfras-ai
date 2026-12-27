/** Export and import of conversations and settings. */
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { getConversation, getMessages, listConversations, saveConversation, uid } from './db';
import { sanitizeSettings } from './settings';
import type { Conversation, Message, Settings } from './types';

export function toJsonl(conversation: Conversation, messages: Message[]): string {
  return [{ type: 'conversation', ...conversation }, ...messages.map((m) => ({ type: 'message', ...m }))]
    .map((row) => JSON.stringify(row))
    .join('\n');
}

/** Validates every field used by the interface. Imported ids are replaced, so nothing is overwritten. */
export function fromJsonl(text: string): { conversation: Conversation; messages: Message[] } {
  const rows = text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as Record<string, any>);
  const head = rows.find((r) => r.type === 'conversation');
  if (!head || typeof head.title !== 'string') throw new Error('Not a Wolfras AI conversation file');
  const conversationId = uid();
  const source = rows.filter((r) => r.type === 'message');
  const ids = new Map<string, string>(source.map((r) => [String(r.id), uid()]));

  const messages = source.map((r): Message => {
    if (!['user', 'assistant', 'tool'].includes(r.role) || typeof r.content !== 'string') throw new Error('Damaged message in file');
    const { type: _type, ...rest } = r;
    return {
      ...(rest as Message),
      id: ids.get(String(r.id))!,
      conversationId,
      parentId: ids.get(String(r.parentId)) ?? null,
      attachments: Array.isArray(r.attachments) ? r.attachments : undefined,
      toolCalls: Array.isArray(r.toolCalls) ? r.toolCalls : undefined,
      createdAt: Number(r.createdAt) || Date.now(),
    };
  });
  return {
    conversation: {
      id: conversationId,
      title: head.title.slice(0, 200),
      createdAt: Number(head.createdAt) || Date.now(),
      updatedAt: Number(head.updatedAt) || Date.now(),
      leafId: ids.get(String(head.leafId)) ?? messages.at(-1)?.id ?? null,
    },
    messages,
  };
}

export function download(name: string, content: string | Uint8Array, type: string): void {
  const url = URL.createObjectURL(new Blob([content as BlobPart], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const safeName = (title: string) => title.replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 50) || 'chat';

export async function exportConversation(id: string): Promise<void> {
  const conversation = await getConversation(id);
  if (conversation) download(`${safeName(conversation.title)}.jsonl`, toJsonl(conversation, await getMessages(id)), 'application/jsonl');
}

/** The API key and MCP tokens are never written to a file. */
export const exportableSettings = (s: Settings) => ({
  ...s,
  apiKey: undefined,
  mcpServers: s.mcpServers.map((m) => ({ ...m, token: '' })),
});

export async function exportArchive(settings: Settings | null): Promise<Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  let n = 0;
  for (const c of await listConversations()) {
    files[`conversations/${++n}-${safeName(c.title)}.jsonl`] = strToU8(toJsonl(c, await getMessages(c.id)));
  }
  if (settings) files['settings.json'] = strToU8(JSON.stringify(exportableSettings(settings), null, 2));
  return zipSync(files);
}

export interface Imported {
  conversations: number;
  settings: Settings | null;
}

export async function importFiles(files: File[], current: Settings): Promise<Imported> {
  const result: Imported = { conversations: 0, settings: null };

  const take = async (name: string, text: string) => {
    if (name.endsWith('.jsonl')) {
      const { conversation, messages } = fromJsonl(text);
      await saveConversation(conversation, messages);
      result.conversations++;
    } else if (name.endsWith('.json')) {
      const next = sanitizeSettings(JSON.parse(text), result.settings ?? current);
      // Keep tokens already stored here for servers that come back without one.
      next.mcpServers = next.mcpServers.map((m) => ({ ...m, token: m.token || current.mcpServers.find((o) => o.url === m.url)?.token || '' }));
      result.settings = next;
    } else throw new Error(`Unsupported file: ${name}`);
  };

  for (const file of files) {
    if (file.name.endsWith('.zip')) {
      let total = 0;
      const entries = unzipSync(new Uint8Array(await file.arrayBuffer()), {
        // Refuses archives that would expand to an unreasonable size.
        filter: (f) => (total += f.originalSize) < 500 * 1024 * 1024 && /\.jsonl?$/.test(f.name),
      });
      for (const [name, bytes] of Object.entries(entries)) await take(name, strFromU8(bytes));
    } else await take(file.name, await file.text());
  }
  return result;
}
