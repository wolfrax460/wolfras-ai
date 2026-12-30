/**
 * Shell commands. "linux" is a locked-down WSL distro that sees only the workspace folder.
 * "ubuntu" and "kali" are the computer's own WSL distros: not sandboxed, and only if the owner allows it.
 * "windows" is PowerShell, offered only inside Windows Sandbox unless the owner allows it on the PC.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { causeOf, report } from './report.js';
import { ToolError, type Workspace } from './workspace.js';

export type Target = 'linux' | 'windows' | 'cmd' | 'ubuntu' | 'kali';
const TARGETS: readonly string[] = ['linux', 'windows', 'cmd', 'ubuntu', 'kali'];

/** Older WSL answers in UTF-16, which arrives as letters with zero bytes between them. */
export const distroNames = (output: string) => output.replace(/[\0\uFEFF\uFFFD]/g, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

function listDistros(): string[] {
  const out = spawnSync('wsl.exe', ['--list', '--quiet'], { env: { ...process.env, WSL_UTF8: '1' }, timeout: 10_000, windowsHide: true });
  return out.status === 0 ? distroNames(out.stdout.toString()) : [];
}

/** C:\\my\\site is /mnt/c/my/site inside WSL. */
export function wslPath(path: string): { drive: string; path: string } {
  const match = /^([a-z]):[\\/]*(.*)$/i.exec(path);
  if (!match) throw new ToolError('WSL can only work in a folder on a drive letter');
  const drive = match[1]!.toLowerCase();
  return { drive, path: `/mnt/${drive}/${match[2]!.replace(/\\/g, '/')}`.replace(/\/$/, '') };
}

export interface ShellOptions {
  /** Repository root: the WSL disk lives in <root>/wsl. */
  root: string;
  allowHostShell: boolean;
  timeoutSeconds: number;
  platform?: NodeJS.Platform;
  user?: string;
  /** Replaced in tests. */
  distros?: () => string[];
}

const LIMIT = 8000;

export function createShell(options: ShellOptions, files: Workspace) {
  const platform = options.platform ?? process.platform;
  const inSandbox = (options.user ?? process.env.USERNAME) === 'WDAGUtilityAccount';
  const disk = join(options.root, 'wsl', 'ext4.vhdx');
  const letter = parse(options.root).root.replace(/[^a-z]/gi, '').toLowerCase() || 'x';
  // One name per drive letter: registering never touches an existing disk.
  const distro = `wolfras-${letter}`;

  // Asked again at most every 30 seconds, so a distro installed meanwhile shows up without a restart.
  let found: { at: number; names: string[] } | null = null;
  /** A copy of the owner's distribution carried next to the app (copy-wsl-to-flash.bat). */
  const carried = (target: 'ubuntu' | 'kali') => {
    const vhdx = join(options.root, 'sandbox', `${target}.vhdx`);
    if (platform !== 'win32' || !existsSync(vhdx)) return null;
    let user = '';
    try {
      user = String(JSON.parse(readFileSync(join(options.root, 'sandbox', 'wsl.json'), 'utf8'))[target]?.user ?? '');
    } catch {
      // No record: the distribution's own default user is used.
    }
    return { vhdx, user, name: `wolfras-${target}-${letter}` };
  };

  const distroFor = (target: 'ubuntu' | 'kali') => {
    const own = carried(target);
    if (own) return own.name;
    if (!found || Date.now() - found.at > 30_000) found = { at: Date.now(), names: (options.distros ?? listDistros)() };
    return found.names.find((n) => (target === 'ubuntu' ? /^ubuntu/i : /^kali/i).test(n));
  };

  const targets = (): Target[] => {
    const out: Target[] = [];
    if (platform === 'win32') {
      if (!inSandbox && existsSync(disk)) out.push('linux');
      if (inSandbox || options.allowHostShell) out.push('windows', 'cmd');
      if (!inSandbox && options.allowHostShell) for (const t of ['ubuntu', 'kali'] as const) if (distroFor(t)) out.push(t);
    } else if (options.allowHostShell) out.push('linux');
    return out;
  };

  /** True when a command cannot reach the owner's files outside the workspace. */
  const sandboxed = (target: Target) => (platform === 'win32' ? target === 'linux' || inSandbox : false);

  /** Registers a disk with WSL the first time it is used on this computer. */
  async function register(name: string, vhdx: string, what: string): Promise<void> {
    const list = await run('wsl.exe', ['--list', '--quiet']);
    if (list.text.split(/\r?\n/).some((l) => l.trim() === name)) return;
    const added = await run('wsl.exe', ['--import-in-place', name, vhdx]);
    if (added.code !== 0) throw new ToolError(report(`opening ${what} (wsl --import-in-place)`, added.text, 'The command did not run.'));
  }

  const run = (file: string, args: string[]) =>
    new Promise<{ code: number | null; text: string }>((done) => {
      const child = spawn(file, args, { env: { ...process.env, WSL_UTF8: '1' }, windowsHide: true });
      let text = '';
      child.stdout.on('data', (d) => (text += d));
      child.stderr.on('data', (d) => (text += d));
      const timer = setTimeout(() => {
        text += '\nNo answer after 60 seconds.';
        child.kill();
      }, 60_000);
      child.on('error', (e) => (clearTimeout(timer), done({ code: -1, text: e.message })));
      child.on('close', (code) => (clearTimeout(timer), done({ code, text: text.replace(/\0/g, '') })));
    });

  /** Each folder has its own mount point, so chats running side by side never swap folders. */
  async function prepareLinux(folder: string): Promise<string> {
    const at = `/workspaces/${createHash('sha256').update(folder).digest('hex').slice(0, 12)}`;
    if (platform !== 'win32') return at;
    await register(distro, disk, 'the Linux sandbox');
    const mount = () =>
      run('wsl.exe', [
        '-d', distro, '-u', 'root', '--exec', 'sh', '-c',
        'mountpoint -q "$2" || { mkdir -p "$2" && mount -t drvfs "$1" "$2" -o uid=1000,gid=1000; }', 'sh', folder, at,
      ]);
    let mounted = await mount();
    if (mounted.code !== 0) {
      // A sandbox left half-started is the usual reason: restart it once.
      await run('wsl.exe', ['--terminate', distro]);
      mounted = await mount();
    }
    if (mounted.code !== 0) {
      throw new ToolError(report(`mounting ${folder} into the Linux sandbox (mount -t drvfs)`, mounted.text, 'Restarted the sandbox and tried once more. It failed again, so the command did not run.'));
    }
    return at;
  }

  /** WSL mounts fixed drives by itself, but not flash disks. */
  async function mountDrive(distroName: string, drive: string): Promise<void> {
    const mounted = await run('wsl.exe', [
      '-d', distroName, '-u', 'root', '--exec', 'sh', '-c',
      'mountpoint -q "/mnt/$1" || { mkdir -p "/mnt/$1" && mount -t drvfs "$2" "/mnt/$1"; }', 'sh', drive, `${drive.toUpperCase()}:`,
    ]);
    if (mounted.code !== 0) throw new ToolError(report(`mounting drive ${drive.toUpperCase()}: in ${distroName}`, mounted.text, 'The command did not run.'));
  }

  /** The command text goes in on stdin or encoded, never through another shell's quoting. */
  async function launch(target: Target, command: string, seconds: number, root = false): Promise<ChildProcess> {
    const cwd = files.path('.');
    // As root there is nothing for sudo to do, and a password prompt would only hang.
    const script = root ? `sudo() { "$@"; }\n${command}` : command;
    const env: NodeJS.ProcessEnv = { ...process.env, WSL_UTF8: '1' };
    // The server's secrets are not the command's business.
    for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(name)) delete env[name];
    if (target === 'windows') {
      const encoded = Buffer.from(`$ProgressPreference='SilentlyContinue'\n${command}`, 'utf16le').toString('base64');
      const shell = platform === 'win32' ? 'powershell.exe' : 'pwsh';
      return spawn(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { cwd, env, windowsHide: true });
    }
    if (target === 'cmd') {
      // A batch file, so several lines work and nothing passes through a second shell's quoting.
      const batch = join(tmpdir(), `wolfras-${process.pid}-${Date.now()}-${next++}.cmd`);
      writeFileSync(batch, `@echo off\r\nchcp 65001 >nul\r\n${command.replace(/\r?\n/g, '\r\n')}\r\n`);
      const child = spawn('cmd.exe', ['/d', '/c', batch], { cwd, env, windowsHide: true });
      child.once('close', () => rmSync(batch, { force: true }));
      return child;
    }
    if (target === 'ubuntu' || target === 'kali') {
      const own = carried(target);
      if (own) await register(own.name, own.vhdx, `your ${target} on this disk`);
      const name = distroFor(target)!;
      const at = wslPath(cwd);
      await mountDrive(name, at.drive);
      const user = root ? ['-u', 'root'] : own?.user ? ['-u', own.user] : [];
      const child = spawn('wsl.exe', ['-d', name, ...user, '--cd', at.path, '--exec', 'timeout', '-k', '5', String(seconds), 'bash', '-s'], { env, windowsHide: true });
      child.stdin?.end(script);
      return child;
    }
    const mount = await prepareLinux(cwd);
    const child =
      platform === 'win32'
        ? spawn('wsl.exe', ['-d', distro, '-u', root ? 'root' : 'wolf', '--cd', mount, '--exec', 'timeout', '-k', '5', String(seconds), 'bash', '-s'], { env, windowsHide: true })
        : spawn('bash', ['-s'], { cwd, env, detached: true });
    child.stdin?.end(script);
    return child;
  }

  const kill = (child: ChildProcess) => {
    if (child.exitCode !== null || !child.pid) return;
    if (platform === 'win32') spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true });
    else {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }
  };

  interface Job {
    child: ChildProcess;
    output: string;
    status: string;
    closed: Promise<void>;
  }
  const jobs = new Map<string, Job>();
  let next = 1;
  const running = new Set<ChildProcess>();

  async function start(target: Target, command: string, seconds: number, root: boolean): Promise<Job> {
    const child = await launch(target, command, seconds, root);
    running.add(child);
    child.once('close', () => running.delete(child));
    let finish = () => {};
    const job: Job = { child, output: '', status: 'running', closed: new Promise((r) => (finish = r)) };
    const add = (d: Buffer) => (job.output = (job.output + d.toString()).slice(-LIMIT));
    child.stdout?.on('data', add);
    child.stderr?.on('data', add);
    const timer = setTimeout(() => {
      job.status = `stopped after ${seconds}s`;
      kill(child);
    }, seconds * 1000);
    child.on('error', (e) => {
      job.status = `failed: ${e.message}`;
      clearTimeout(timer);
      finish();
    });
    child.on('close', (code) => {
      if (job.status === 'running') job.status = `exit code ${code}`;
      clearTimeout(timer);
      finish();
    });
    return job;
  }

  const describe = (job: Job, command = 'the background command') => {
    const plain = `[${job.status}]\n${job.output || '(no output)'}`;
    if (job.status.startsWith('stopped after')) {
      return report(command, plain, 'The command was stopped. Nothing was retried.', {
        why: 'It ran longer than the time limit, or it was waiting for someone to type.',
        side: 'A limit of this app.',
        fix: 'Run it in the background, add the flag that skips questions (such as -y), or raise COMMAND_TIMEOUT_SECONDS in .env.',
      });
    }
    if (job.status.startsWith('failed')) return report(command, plain, 'The command did not run.');
    const cause = job.status === 'exit code 0' || job.status === 'running' ? null : causeOf(job.output);
    return cause ? `${plain}\nLikely cause: ${cause.why} (${cause.side}) Try: ${cause.fix}` : plain;
  };
  const find = (id: string) => {
    const job = jobs.get(id);
    if (!job) throw new ToolError('No background command with that id');
    return job;
  };

  /** "sudo" written where a command starts. Anything sneakier just runs without root, and fails. */
  const needsRoot = (command: string) => /(^|[\n;&|(]\s*)sudo\s/.test(command);

  function choose(asked: unknown): Target {
    const available = targets();
    const target = typeof asked === 'string' && TARGETS.includes(asked) ? (asked as Target) : available[0];
    if (!target || !available.includes(target)) {
      throw new ToolError(`That shell is not available. Available: ${available.join(', ') || 'none. See the README, "Sandboxes"'}`);
    }
    return target;
  }

  return {
    targets,
    sandboxed,
    choose,
    needsRoot,
    /**
     * A command the owner typed. Output is passed on as it arrives, and the folder it ends in
     * is returned, so "cd" lasts from one command to the next.
     */
    async terminal(
      target: Target,
      command: string,
      from: string,
      root: boolean,
      onData: (text: string) => void,
      signal: AbortSignal,
    ): Promise<{ code: number | null; cwd: string }> {
      const linux = target !== 'windows' && target !== 'cmd';
      const script =
        target === 'cmd'
          ? `${from ? `cd /d "${from.replace(/["%\r\n]/g, '')}"\n` : ''}${command}\necho \x1e%CD%`
          : target === 'windows'
          ? `${from ? `Set-Location -LiteralPath '${from.replace(/'/g, "''")}'\n` : ''}${command}\nWrite-Output "\`n$([char]30)$((Get-Location).Path)"`
          : `${from ? `cd -- '${from.replace(/'/g, `'\\''`)}'\n` : ''}${command}\n__code=$?\nprintf '\\n\\036%s' "$PWD"\nexit $__code`;
      const child = await launch(target, script, 600, linux && (root || needsRoot(command)));
      running.add(child);
      let after: string | null = null;
      const take = (d: Buffer) => {
        const text = d.toString().replace(/\0/g, '');
        if (after !== null) return void (after += text);
        const at = text.indexOf('\x1e');
        if (at < 0) return onData(text);
        onData(text.slice(0, at));
        after = text.slice(at + 1);
      };
      child.stdout?.on('data', take);
      child.stderr?.on('data', take);
      const stop = () => kill(child);
      signal.addEventListener('abort', stop, { once: true });
      const timer = setTimeout(() => {
        onData('\nStopped after 10 minutes.\n');
        stop();
      }, 600_000);
      const code = await new Promise<number | null>((done) => {
        child.on('error', (e) => (onData(e.message), done(-1)));
        child.on('close', done);
      });
      clearTimeout(timer);
      running.delete(child);
      return { code, cwd: ((after as string | null) ?? '').trim() || from };
    },
    async run(target: Target, command: string, background: boolean, asRoot = false): Promise<string> {
      const root = target !== 'windows' && target !== 'cmd' && (asRoot || needsRoot(command));
      if (background) {
        if ([...jobs.values()].filter((j) => j.status === 'running').length >= 4) throw new ToolError('Too many background commands. Stop one first.');
        const id = String(next++);
        jobs.set(id, await start(target, command, 3600, root));
        return `Started in the background with id ${id}`;
      }
      const job = await start(target, command, options.timeoutSeconds, root);
      await job.closed;
      return describe(job, `the ${target} command: ${command.slice(0, 200)}`);
    },
    output: (id: string) => describe(find(id)),
    stop(id: string): string {
      const job = find(id);
      if (job.status === 'running') job.status = 'stopped';
      kill(job.child);
      return describe(job);
    },
    /** Ends every command, including one a reply is waiting for. */
    close: () => running.forEach(kill),
  };
}
