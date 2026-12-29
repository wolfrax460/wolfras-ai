/** Questions the AI's tools are waiting on. The app shows the oldest one as a card. */
export interface Approval {
  name: string;
  args: Record<string, unknown>;
  sandboxed: boolean;
  chat?: { id: string; title: string };
  answer: (allowed: boolean) => void;
}

let pending: Approval[] = [];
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
const kind = (r: Omit<Approval, 'answer'>) => `${r.chat?.id ?? ''} ${r.name} ${String(r.args.target ?? '')} ${runsAsRoot(r.args)} ${r.sandboxed}`;
export const runsAsRoot = (args: Record<string, unknown>) =>
  args.root === true || /(^|[\n;&|(]\s*)sudo\s/.test(typeof args.command === 'string' ? args.command : '');
export const allowForTask = (request: Omit<Approval, 'answer'>) => void allowedForTask.add(kind(request));
export const endTask = (chatId: string) => {
  for (const entry of allowedForTask) if (entry.startsWith(`${chatId} `)) allowedForTask.delete(entry);
};

export function ask(request: Omit<Approval, 'answer'>, signal: AbortSignal): Promise<boolean> {
  if (allowedForTask.has(kind(request))) return Promise.resolve(true);
  return new Promise((resolve) => {
    const entry: Approval = {
      ...request,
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
