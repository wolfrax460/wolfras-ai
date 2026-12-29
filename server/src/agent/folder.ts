/** The folder the agent works in: its own workspace, or one the user picked. Only the user can change it. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, join, parse, relative, resolve, sep, isAbsolute } from 'node:path';
import { ToolError } from './workspace.js';

export const CHAT_FOLDERS = 'wolfras-workspaces';

const inside = (parent: string, child: string) => {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

export class WorkingFolder {
  private readonly file: string;
  /** The folder of the chat a request belongs to. */
  private readonly chat = new AsyncLocalStorage<string>();

  constructor(private readonly paths: { dataDir: string; rootDir: string; workspaceDir: string }) {
    this.file = join(paths.dataDir, 'folder.json');
  }

  private saved(): { folder?: string; computers?: Record<string, string> } {
    try {
      return JSON.parse(readFileSync(this.file, 'utf8')) as { folder?: string; computers?: Record<string, string> };
    } catch {
      return {};
    }
  }

  /** Whether the user has answered "where should work go?" on this computer. */
  chosen(): boolean {
    const { folder, computers } = this.saved();
    return computers?.[hostname()] !== undefined || (!!folder && existsSync(folder));
  }

  /** This computer's default folder, or '' for the built-in workspace. A flash disk meets many computers. */
  home(): string {
    const { folder, computers } = this.saved();
    const value = computers?.[hostname()] ?? folder ?? '';
    return value && existsSync(value) ? value : '';
  }

  /** The picked folder, or null when the built-in workspace is in use. */
  picked(): string | null {
    return (this.chat.getStore() ?? this.home()) || null;
  }

  /** A new folder for one chat, under this computer's default. Made by the app, so it needs no asking. */
  create(name: string): string {
    const parent = join(this.home() || this.paths.workspaceDir, CHAT_FOLDERS);
    const folder = join(parent, name);
    mkdirSync(folder, { recursive: true });
    // Private by default: the default folder may be a git repository.
    if (!existsSync(join(parent, '.gitignore'))) writeFileSync(join(parent, '.gitignore'), '*\n');
    return realpathSync(folder);
  }

  /** The user's own files, as opposed to a folder the app made. */
  userOwned(): boolean {
    const folder = this.picked();
    return folder !== null && basename(dirname(folder)) !== CHAT_FOLDERS;
  }

  within<T>(chosen: string | undefined, run: () => T): T {
    return chosen === undefined ? run() : this.chat.run(this.check(chosen), run);
  }

  current(): string {
    return this.picked() ?? this.paths.workspaceDir;
  }

  set(value: string): void {
    const folder = this.check(value);
    const saved = this.saved();
    writeFileSync(this.file, JSON.stringify({ computers: { ...saved.computers, [hostname()]: folder } }));
  }

  private check(value: string): string {
    // The data folder must exist for the overlap check to see it.
    mkdirSync(this.paths.dataDir, { recursive: true });
    let folder = '';
    if (value.trim()) {
      const full = resolve(value.trim().replace(/^"|"$/g, ''));
      if (!isAbsolute(value.trim().replace(/^"|"$/g, '')) || !existsSync(full) || !statSync(full).isDirectory()) {
        throw new ToolError('Give the full path of a folder that exists');
      }
      folder = realpathSync(full);
      if (parse(folder).root === folder) throw new ToolError('Pick a folder, not a whole drive');
      // Wolfras's own folder holds the API keys.
      // Chat workspaces inside the built-in one are the only folders allowed within the app.
      const builtIn = existsSync(this.paths.workspaceDir) && inside(realpathSync(this.paths.workspaceDir), folder);
      for (const own of builtIn ? [] : [this.paths.rootDir, this.paths.dataDir]) {
        if (existsSync(own) && (inside(realpathSync(own), folder) || inside(folder, realpathSync(own)))) {
          throw new ToolError('That folder overlaps Wolfras AI itself, which holds your keys');
        }
      }
    }
    return folder;
  }
}
