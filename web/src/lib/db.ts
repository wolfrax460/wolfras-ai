import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { sanitizeSettings } from './settings';
import type { Conversation, Message, Settings } from './types';

interface Schema extends DBSchema {
  conversations: { key: string; value: Conversation };
  messages: { key: string; value: Message; indexes: { conversation: string } };
  settings: { key: string; value: unknown };
}

let handle: Promise<IDBPDatabase<Schema>> | undefined;

const db = () =>
  (handle ??= openDB<Schema>('wolfras-ai', 1, {
    upgrade(d) {
      d.createObjectStore('conversations', { keyPath: 'id' });
      d.createObjectStore('messages', { keyPath: 'id' }).createIndex('conversation', 'conversationId');
      d.createObjectStore('settings');
    },
  }));

export const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

export async function listConversations(): Promise<Conversation[]> {
  const all = await (await db()).getAll('conversations');
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export const getConversation = async (id: string) => (await db()).get('conversations', id);
export const putConversation = async (c: Conversation) => void (await (await db()).put('conversations', c));

export const getMessages = async (conversationId: string) =>
  (await (await db()).getAllFromIndex('messages', 'conversation', conversationId)).sort((a, b) => a.createdAt - b.createdAt);

export const allMessages = async () => (await db()).getAll('messages');

export const putMessage = async (m: Message) => void (await (await db()).put('messages', m));

export async function saveConversation(conversation: Conversation, messages: Message[]): Promise<void> {
  const tx = (await db()).transaction(['conversations', 'messages'], 'readwrite');
  await Promise.all([
    tx.objectStore('conversations').put(conversation),
    ...messages.map((m) => tx.objectStore('messages').put(m)),
    tx.done,
  ]);
}

export async function deleteConversation(id: string): Promise<void> {
  const tx = (await db()).transaction(['conversations', 'messages'], 'readwrite');
  const keys = await tx.objectStore('messages').index('conversation').getAllKeys(id);
  await Promise.all([
    tx.objectStore('conversations').delete(id),
    ...keys.map((k) => tx.objectStore('messages').delete(k)),
    tx.done,
  ]);
}

export async function deleteEverything(): Promise<void> {
  const d = await db();
  await Promise.all([d.clear('conversations'), d.clear('messages'), d.clear('settings')]);
}

export const loadSettings = async () => sanitizeSettings(await (await db()).get('settings', 'main'));
export const storeSettings = async (s: Settings) => void (await (await db()).put('settings', s, 'main'));
