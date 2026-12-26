/** Fixed one-minute window counter. */
export class RateLimiter {
  private hits = new Map<string, { count: number; reset: number }>();

  constructor(private readonly limit: number, private readonly windowMs = 60_000, private readonly now = Date.now) {}

  /** Seconds to wait, or 0 if the request is allowed. */
  take(id: string): number {
    const t = this.now();
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.reset <= t) this.hits.delete(k);
    let entry = this.hits.get(id);
    if (!entry || entry.reset <= t) this.hits.set(id, (entry = { count: 0, reset: t + this.windowMs }));
    if (entry.count >= this.limit) return Math.ceil((entry.reset - t) / 1000);
    entry.count++;
    return 0;
  }

  /** Seconds left if the id is already over the limit, without counting a hit. */
  blocked(id: string): number {
    const entry = this.hits.get(id);
    const t = this.now();
    return entry && entry.reset > t && entry.count >= this.limit ? Math.ceil((entry.reset - t) / 1000) : 0;
  }
}

export class QueueFullError extends Error {}

interface Waiter {
  owner: string;
  start: () => void;
}

export class RequestQueue {
  private active = 0;
  private waiting: Waiter[] = [];
  private perOwner = new Map<string, number>();

  constructor(private readonly concurrency: number, private readonly size: number, private readonly perKey: number) {}

  /** Resolves with a release function once a slot is free. */
  acquire(owner: string, signal: AbortSignal): Promise<() => void> {
    const mine = this.perOwner.get(owner) ?? 0;
    if (mine >= this.perKey) return Promise.reject(new QueueFullError('Too many requests in progress for this key'));
    if (this.active >= this.concurrency && this.waiting.length >= this.size) {
      return Promise.reject(new QueueFullError('The server queue is full'));
    }
    if (signal.aborted) return Promise.reject(new Error('aborted'));
    this.perOwner.set(owner, mine + 1);

    const forget = () => {
      const left = (this.perOwner.get(owner) ?? 1) - 1;
      if (left) this.perOwner.set(owner, left);
      else this.perOwner.delete(owner);
    };

    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        owner,
        start: () => {
          signal.removeEventListener('abort', onAbort);
          this.active++;
          let released = false;
          resolve(() => {
            if (released) return;
            released = true;
            this.active--;
            forget();
            this.waiting.shift()?.start();
          });
        },
      };
      const onAbort = () => {
        this.waiting = this.waiting.filter((w) => w !== waiter);
        forget();
        reject(new Error('aborted'));
      };
      if (this.active < this.concurrency) return waiter.start();
      signal.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(waiter);
    });
  }
}
