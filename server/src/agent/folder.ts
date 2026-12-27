/** The folder the agent works in: its own workspace, or one the user picked. Only the user can change it. */
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, parse, relative, resolve, sep, isAbsolute } from 'node:path';
import { ToolError } from './workspace.js';

const inside = (parent: string, child: string) => {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

export class WorkingFolder {
  private readonly file: string;

  constructor(private readonly paths: { dataDir: string; rootDir: string; workspaceDir: string }) {
    this.file = join(paths.dataDir, 'folder.json');
  }

  /** The picked folder, or null when none is picked or it is not on this computer. */
  picked(): string | null {
    try {
      const { folder } = JSON.parse(readFileSync(this.file, 'utf8')) as { folder?: string };
      return folder && existsSync(folder) ? folder : null;
    } catch {
      return null;
    }
  }

  current(): string {
    return this.picked() ?? this.paths.workspaceDir;
  }

  set(value: string): void {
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
      for (const own of [this.paths.rootDir, this.paths.dataDir]) {
        if (existsSync(own) && (inside(realpathSync(own), folder) || inside(folder, realpathSync(own)))) {
          throw new ToolError('That folder overlaps Wolfras AI itself, which holds your keys');
        }
      }
    }
    writeFileSync(this.file, JSON.stringify({ folder }));
  }
}
