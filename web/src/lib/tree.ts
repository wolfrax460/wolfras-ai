/** Messages form a tree: editing or regenerating adds a branch instead of destroying the old one. */
import type { Message } from './types';

export function pathTo(messages: Message[], leafId: string | null): Message[] {
  const byId = new Map(messages.map((m) => [m.id, m]));
  const path: Message[] = [];
  const seen = new Set<string>();
  for (let id = leafId; id && !seen.has(id); ) {
    seen.add(id);
    const message = byId.get(id);
    if (!message) break;
    path.unshift(message);
    id = message.parentId;
  }
  return path;
}

export const siblingsOf = (messages: Message[], message: Message) =>
  messages.filter((m) => m.parentId === message.parentId && m.role === message.role).sort((a, b) => a.createdAt - b.createdAt);

/** The newest message below a branch point. */
export function leafUnder(messages: Message[], id: string): string {
  let current = id;
  for (let i = 0; i < messages.length; i++) {
    const children = messages.filter((m) => m.parentId === current).sort((a, b) => b.createdAt - a.createdAt);
    if (!children[0]) break;
    current = children[0].id;
  }
  return current;
}
