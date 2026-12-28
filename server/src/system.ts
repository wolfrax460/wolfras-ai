/** What the "Advanced" panel shows about this computer. */
import { statfsSync } from 'node:fs';
import { cpus, freemem, totalmem } from 'node:os';

const times = () =>
  cpus().reduce(
    (sum, c) => {
      const all = c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
      return { busy: sum.busy + all - c.times.idle, all: sum.all + all };
    },
    { busy: 0, all: 0 },
  );

let last = times();

export function systemStats(dir: string) {
  const now = times();
  const all = now.all - last.all;
  const cpu = all > 0 ? Math.round(((now.busy - last.busy) / all) * 100) : 0;
  last = now;
  let diskFree: number | null = null;
  try {
    const disk = statfsSync(dir);
    diskFree = disk.bavail * disk.bsize;
  } catch {
    // Not every file system reports it.
  }
  return { cpu, ramUsed: totalmem() - freemem(), ramTotal: totalmem(), diskFree };
}
