/**
 * Shell commands. "linux" is a locked-down WSL distro that sees only the workspace folder.
 * "windows" is PowerShell, offered only inside Windows Sandbox unless the owner allows it on the PC.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, parse } from 'node:path';
import { ToolError, type Workspace } from './workspace.js';

export type Target = 'linux' | 'windows';

export interface ShellOptions {
  /** Repository root: the WSL disk lives in <root>/wsl. */
  root: string;
  allowHostShell: boolean;
  timeoutSeconds: number;
  platform?: NodeJS.Platform;
  user?: string;
}

const LIMIT = 8000;

export function createShell(options: ShellOptions, files: Workspace) {
  const platform = options.platform ?? process.platform;
  const inSandbox = (options.user ?? process.env.USERNAME) === 'WDAGUtilityAccount';
  const disk = join(options.root, 'wsl', 'ext4.vhdx');
  const letter = parse(options.root).root.replace(/[^a-z]/gi, '').toLowerCase() || 'x';
  // One name per drive letter: registering never touches an existing disk.
  const distro = `wolfras-${letter}`;

  const targets = (): Target[] => {
    const out: Target[] = [];
    if (platform === 'win32') {
      if (!inSandbox && existsSync(disk)) out.push('linux');
      if (inSandbox || options.allowHostShell) out.push('windows');
    } else if (options.allowHostShell) out.push('linux');
    return out;
  };

  /** True when a command cannot reach the owner's files outside the workspace. */
  const sandboxed = (target: Target) => (platform === 'win32' ? target === 'linux' || inSandbox : false);

  const run = (file: string, args: string[]) =>
    new Promise<{ code: number | null; text: string }>((done) => {
      const child = spawn(file, args, { env: { ...process.env, WSL_UTF8: '1' }, windowsHide: true });
      let text = '';
      child.stdout.on('data', (d) => (text += d));
      child.stderr.on('data', (d) => (text += d));
      child.on('error', (e) => done({ code: -1, text: e.message }));
      child.on('close', (code) => done({ code, text }));
    });

  async function prepareLinux(): Promise<void> {
    if (platform !== 'win32') return;
    const list = await run('wsl.exe', ['--list', '--quiet']);
    if (!list.text.split(/\r?\n/).some((l) => l.trim() === distro)) {
      const added = await run('wsl.exe', ['--import-in-place', distro, disk]);
      if (added.code !== 0) throw new ToolError(`Could not open the Linux sandbox: ${added.text.trim()}`);
    }
    const mounted = await run('wsl.exe', [
      '-d', distro, '-u', 'root', '--exec', 'sh', '-c',
      'umount -l /workspace 2>/dev/null; mount -t drvfs "$1" /workspace -o uid=1000,gid=1000', 'sh', files.path('.'),
    ]);
    if (mounted.code !== 0) throw new ToolError(`Could not mount the workspace: ${mounted.text.trim()}`);
  }

  /** The command text goes in on stdin or encoded, never through another shell's quoting. */
  async function launch(target: Target, command: string, seconds: number): Promise<ChildProcess> {
    const cwd = files.path('.');
    const env: NodeJS.ProcessEnv = { ...process.env, WSL_UTF8: '1' };
    // The server's secrets are not the command's business.
    for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(name)) delete env[name];
    if (target === 'windows') {
      const encoded = Buffer.from(`$ProgressPreference='SilentlyContinue'\n${command}`, 'utf16le').toString('base64');
      const shell = platform === 'win32' ? 'powershell.exe' : 'pwsh';
      return spawn(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { cwd, env, windowsHide: true });
    }
    await prepareLinux();
    const child =
      platform === 'win32'
        ? spawn('wsl.exe', ['-d', distro, '-u', 'wolf', '--cd', '/workspace', '--exec', 'timeout', '-k', '5', String(seconds), 'bash', '-s'], { env, windowsHide: true })
        : spawn('bash', ['-s'], { cwd, env, detached: true });
    child.stdin?.end(command);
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

  async function start(target: Target, command: string, seconds: number): Promise<Job> {
    const child = await launch(target, command, seconds);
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

  const report = (job: Job) => `[${job.status}]\n${job.output || '(no output)'}`;
  const find = (id: string) => {
    const job = jobs.get(id);
    if (!job) throw new ToolError('No background command with that id');
    return job;
  };

  function choose(asked: unknown): Target {
    const available = targets();
    const target = asked === 'linux' || asked === 'windows' ? asked : available[0];
    if (!target || !available.includes(target)) {
      throw new ToolError(`That shell is not available. Available: ${available.join(', ') || 'none. See the README, "Sandboxes"'}`);
    }
    return target;
  }

  return {
    targets,
    sandboxed,
    choose,
    async run(target: Target, command: string, background: boolean): Promise<string> {
      if (background) {
        if ([...jobs.values()].filter((j) => j.status === 'running').length >= 4) throw new ToolError('Too many background commands. Stop one first.');
        const id = String(next++);
        jobs.set(id, await start(target, command, 3600));
        return `Started in the background with id ${id}`;
      }
      const job = await start(target, command, options.timeoutSeconds);
      await job.closed;
      return report(job);
    },
    output: (id: string) => report(find(id)),
    stop(id: string): string {
      const job = find(id);
      if (job.status === 'running') job.status = 'stopped';
      kill(job.child);
      return report(job);
    },
    /** Ends every command, including one a reply is waiting for. */
    close: () => running.forEach(kill),
  };
}
