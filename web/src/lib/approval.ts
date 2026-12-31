/** Questions the AI's tools are waiting on. The app shows the oldest one as a card. */
import { uid } from './db';
export interface Approval {
  /** So an answer from the phone cannot land on the next question. */
  id: string;
  name: string;
  args: Record<string, unknown>;
  sandboxed: boolean;
  chat?: { id: string; title: string };
  answer: (allowed: boolean) => void;
}

let pending: Approval[] = [];
export const all = (): readonly Approval[] => pending;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
/** Tools the user allowed until a chat's piece of work ends. */
const allowedForTask = new Set<string>();

export const current = (): Approval | null => pending[0] ?? null;
export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
/** "Allow for this task" covers one tool in one shell: saying yes in the sandbox is not yes as root. */
const kind = (r: Omit<Approval, 'answer' | 'id'>) => `${r.chat?.id ?? ''} ${r.name} ${String(r.args.target ?? '')} ${runsAsRoot(r.args)} ${r.sandboxed}`;
export const runsAsRoot = (args: Record<string, unknown>) =>
  args.root === true || /(^|[\n;&|(]\s*)sudo\s/.test(typeof args.command === 'string' ? args.command : '');
export const allowForTask = (request: Omit<Approval, 'answer' | 'id'>) => void allowedForTask.add(kind(request));
export const endTask = (chatId: string) => {
  for (const entry of allowedForTask) if (entry.startsWith(`${chatId} `)) allowedForTask.delete(entry);
};

export function ask(request: Omit<Approval, 'answer' | 'id'>, signal: AbortSignal): Promise<boolean> {
  if (allowedForTask.has(kind(request))) return Promise.resolve(true);
  return new Promise((resolve) => {
    const entry: Approval = {
      ...request,
      id: uid(),
      answer: (allowed) => {
        signal.removeEventListener('abort', cancel);
        pending = pending.filter((p) => p !== entry);
        changed();
        resolve(allowed);
      },
    };
    const cancel = () => entry.answer(false);
    signal.addEventListener('abort', cancel, { once: true });
    pending = [...pending, entry];
    changed();
  });
}
