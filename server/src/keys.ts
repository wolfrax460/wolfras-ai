import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface KeyRecord {
  id: string;
  name: string;
  hash: string;
  admin: boolean;
  createdAt: string;
  revokedAt: string | null;
}

// Keys are 256 random bits, so a fast hash is enough: there is nothing to brute-force.
const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

export class KeyStore {
  private readonly file: string;
  private cache: KeyRecord[] = [];
  private stamp = '';

  constructor(private readonly dir: string) {
    this.file = join(dir, 'keys.json');
  }

  /** Re-reads the file when it changes, so revoking a key takes effect without a restart. */
  list(): KeyRecord[] {
    let stamp: string;
    try {
      const s = statSync(this.file);
      stamp = `${s.mtimeMs}:${s.size}:${s.ino}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      this.stamp = '';
      return (this.cache = []);
    }
    if (stamp !== this.stamp) {
      this.cache = JSON.parse(readFileSync(this.file, 'utf8')) as KeyRecord[];
      this.stamp = stamp;
    }
    return this.cache;
  }

  private save(records: KeyRecord[]): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(records, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
    this.stamp = '';
  }

  /** The plain key is returned once and never stored. */
  create(name: string, admin = false): { key: string; record: KeyRecord } {
    const key = `wai_${randomBytes(32).toString('base64url')}`;
    const record: KeyRecord = {
      id: randomBytes(4).toString('hex'),
      name,
      hash: hashKey(key),
      admin,
      createdAt: new Date().toISOString(),
      revokedAt: null,
    };
    this.save([...this.list(), record]);
    return { key, record };
  }

  revoke(id: string): boolean {
    const records = this.list();
    const found = records.find((r) => r.id === id && !r.revokedAt);
    if (!found) return false;
    this.save(records.map((r) => (r === found ? { ...r, revokedAt: new Date().toISOString() } : r)));
    return true;
  }

  /** Deletes every key with this name, so keys made at each start do not pile up. */
  remove(name: string): void {
    this.save(this.list().filter((r) => r.name !== name));
  }

  verify(key: string): KeyRecord | undefined {
    const hash = hashKey(key);
    return this.list().find((r) => !r.revokedAt && r.hash === hash);
  }
}
