/** Questions the AI's tools are waiting on. The app shows the oldest one as a card. */
export interface Approval {
  name: string;
  args: Record<string, unknown>;
  sandboxed: boolean;
  answer: (allowed: boolean) => void;
}

let pending: Approval[] = [];
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
/** Tools the user allowed until this piece of work ends. */
const allowedForTask = new Set<string>();

export const current = (): Approval | null => pending[0] ?? null;
export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const allowForTask = (name: string) => void allowedForTask.add(name);
export const endTask = () => allowedForTask.clear();

export function ask(request: Omit<Approval, 'answer'>, signal: AbortSignal): Promise<boolean> {
  if (allowedForTask.has(request.name)) return Promise.resolve(true);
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
