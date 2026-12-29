/** File access for the agent, confined to one folder. */
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const MAX_FILE = 2 * 1024 * 1024;

export class ToolError extends Error {}

const SKIPPED = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '__pycache__', '.venv', 'target']);

export class Workspace {
  constructor(
    private readonly dir: string | (() => string),
    /** Told about a file just before it is replaced; `before` is null for a new file. */
    private readonly onWrite?: (file: string, name: string, before: Buffer | null) => void,
  ) {}

  /** Refuses anything that would end up outside the folder, including through links. */
  path(name: string): string {
    const dir = typeof this.dir === 'string' ? this.dir : this.dir();
    mkdirSync(dir, { recursive: true });
    const root = realpathSync(dir);
    const target = resolve(root, name || '.');
    let probe = target;
    while (!existsSync(probe)) probe = dirname(probe);
    for (const p of [target, realpathSync(probe)]) {
      const rel = relative(root, p);
      if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new ToolError('That path is outside the workspace');
    }
    return target;
  }

  read(name: string): string {
    const file = this.path(name);
    if (!existsSync(file) || !statSync(file).isFile()) throw new ToolError('No such file');
    if (statSync(file).size > MAX_FILE) throw new ToolError('That file is too large to read');
    return readFileSync(file, 'utf8');
  }

  write(name: string, content: string): string {
    if (Buffer.byteLength(content) > MAX_FILE) throw new ToolError('Content is too large');
    const file = this.path(name);
    mkdirSync(dirname(file), { recursive: true });
    this.onWrite?.(file, name, existsSync(file) ? readFileSync(file) : null);
    writeFileSync(file, content);
    return `Wrote ${content.length} characters to ${name}`;
  }

  edit(name: string, oldText: string, newText: string): string {
    const text = this.read(name);
    const parts = text.split(oldText);
    if (!oldText || parts.length !== 2) throw new ToolError(`old_text must appear exactly once (found ${oldText ? parts.length - 1 : 0})`);
    return this.write(name, parts.join(newText));
  }

  private *walk(folder: string): Generator<string> {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name)) yield* this.walk(full);
      }
      else if (entry.isFile()) yield full;
    }
  }

  /** One level of the folder, folders first. */
  list(dir: string): { name: string; dir: boolean }[] {
    const at = this.path(dir);
    if (!existsSync(at) || !statSync(at).isDirectory()) throw new ToolError('No such folder');
    return readdirSync(at, { withFileTypes: true })
      .map((e) => ({ name: e.name, dir: e.isDirectory() }))
      .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
      .slice(0, 500);
  }

  /** Paths whose name has the filter in it. */
  names(filter: string): string[] {
    const root = this.path('.');
    const out: string[] = [];
    for (const file of this.walk(root)) {
      const name = relative(root, file).split(sep).join('/');
      if (name.toLowerCase().includes(filter.toLowerCase())) out.push(name);
      if (out.length >= 200) break;
    }
    return out;
  }

  /** File names, or matching lines when a phrase is given. */
  search(phrase = ''): string {
    const root = this.path('.');
    const needle = phrase.toLowerCase();
    const out: string[] = [];
    for (const file of this.walk(root)) {
      const name = relative(root, file).split(sep).join('/');
      if (!needle || name.toLowerCase().includes(needle)) out.push(name);
      if (needle && statSync(file).size <= MAX_FILE) {
        readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
          if (line.toLowerCase().includes(needle)) out.push(`${name}:${i + 1}: ${line.trim().slice(0, 200)}`);
        });
      }
      if (out.length >= 100) break;
    }
    return out.slice(0, 100).join('\n') || 'Nothing found';
  }
}
