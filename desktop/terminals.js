/** Real terminals: the shells already on this computer, plus the Linux disks carried with the app. */
const { execFile, execFileSync } = require('node:child_process');
const { existsSync, readFileSync, statSync } = require('node:fs');
const { join, parse } = require('node:path');

const windows = process.platform === 'win32';
const ENV = () => ({ ...process.env, WSL_UTF8: '1', TERM: 'xterm-256color' });

const wsl = (args) =>
  new Promise((done) => {
    execFile('wsl.exe', args, { env: ENV(), windowsHide: true, timeout: 120_000 }, (error, stdout, stderr) =>
      done({ ok: !error, text: `${stdout}${stderr}`.replace(/\0/g, '') || error?.message || '' }));
  });

/** Names of the installed distributions. UTF-16 leftovers are removed. */
const names = (text) => text.split(/\r?\n/).map((l) => l.replace(/[^\x20-\x7e]/g, '').trim()).filter((l) => /^[\w.-]+$/.test(l));

function createTerminals(root) {
  const letter = parse(root).root.replace(/[^a-z]/gi, '').toLowerCase() || 'x';
  const running = new Map();
  let next = 1;

  /** Linux disks copied next to the app by copy-wsl-to-flash.bat. */
  const carried = () =>
    ['ubuntu', 'kali']
      .filter((key) => existsSync(join(root, 'sandbox', `${key}.vhdx`)))
      .map((key) => {
        let user = '';
        try {
          user = JSON.parse(readFileSync(join(root, 'sandbox', 'wsl.json'), 'utf8'))[key]?.user ?? '';
        } catch {
          // No record: the distribution's own default user is used.
        }
        return { key, user, distro: `wolfras-${key}-${letter}`, disk: join(root, 'sandbox', `${key}.vhdx`) };
      });

  async function installed() {
    if (!windows) return [];
    const list = await wsl(['--list', '--quiet']);
    return list.ok ? names(list.text) : [];
  }

  async function shells() {
    if (!windows) return [{ id: 'bash', label: 'bash' }];
    const out = [
      { id: 'powershell', label: 'PowerShell' },
      { id: 'cmd', label: 'Command Prompt' },
    ];
    const pwsh = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe');
    if (existsSync(pwsh)) out.push({ id: 'pwsh', label: 'PowerShell 7' });
    for (const c of carried()) out.push({ id: `disk:${c.key}`, label: `${c.key === 'kali' ? 'Kali' : 'Ubuntu'} (on this disk)` });
    for (const name of await installed()) {
      // docker-desktop is not for typing into; wolfras-* are listed above.
      if (!/^(docker-desktop|wolfras-)/i.test(name)) out.push({ id: `wsl:${name}`, label: name });
    }
    return out;
  }

  /** WSL mounts fixed drives by itself, but not flash disks. */
  async function linuxFolder(distro, folder) {
    const match = /^([a-z]):[\\/]*(.*)$/i.exec(folder);
    if (!match) return '~';
    const drive = match[1].toLowerCase();
    const mounted = await wsl([
      '-d', distro, '-u', 'root', '--exec', 'sh', '-c',
      'mountpoint -q "/mnt/$1" || { mkdir -p "/mnt/$1" && mount -t drvfs "$2" "/mnt/$1"; }', 'sh', drive, `${drive.toUpperCase()}:`,
    ]);
    if (!mounted.ok) return '~';
    return `/mnt/${drive}/${match[2].replace(/\\/g, '/')}`.replace(/\/$/, '');
  }

  /** What to start for a shell id. Only ids from shells() are accepted. */
  async function command(id, folder) {
    if (!(await shells()).some((s) => s.id === id)) throw new Error(`There is no shell called ${id}`);
    if (id === 'bash') return { file: 'bash', args: [], cwd: folder };
    if (id === 'cmd') return { file: 'cmd.exe', args: [], cwd: folder };
    if (id === 'powershell') return { file: 'powershell.exe', args: [], cwd: folder };
    if (id === 'pwsh') return { file: join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe'), args: [], cwd: folder };
    let distro = id.slice(4);
    let user = '';
    if (id.startsWith('disk:')) {
      const c = carried().find((x) => `disk:${x.key}` === id);
      distro = c.distro;
      user = c.user;
      if (!(await installed()).includes(distro)) {
        const added = await wsl(['--import-in-place', distro, c.disk]);
        if (!added.ok) throw new Error(`Windows could not open ${c.disk}:\n${added.text.trim()}\nIs WSL installed on this computer? (wsl --install)`);
      }
    }
    const at = await linuxFolder(distro, folder);
    return { file: 'wsl.exe', args: ['-d', distro, ...(user ? ['-u', user] : []), '--cd', at], cwd: folder };
  }

  async function open(id, folder, cols, rows, onData, onExit) {
    const dir = folder && existsSync(folder) && statSync(folder).isDirectory() ? folder : join(root, 'data', 'workspace');
    const start = await command(id, dir);
    const pty = require('node-pty');
    const child = pty.spawn(start.file, start.args, {
      name: 'xterm-256color',
      cols: size(cols, 80),
      rows: size(rows, 24),
      cwd: existsSync(start.cwd) ? start.cwd : root,
      env: ENV(),
    });
    const key = next++;
    running.set(key, child);
    child.onData((data) => onData(key, data));
    child.onExit(({ exitCode }) => {
      running.delete(key);
      onExit(key, exitCode);
    });
    return key;
  }

  const size = (n, fallback) => (Number.isInteger(n) && n > 1 && n < 1000 ? n : fallback);

  function kill(key) {
    const child = running.get(key);
    running.delete(key);
    try {
      child?.kill();
    } catch {
      // It had already ended.
    }
  }

  return {
    shells,
    open,
    write: (key, data) => typeof data === 'string' && running.get(key)?.write(data),
    resize: (key, cols, rows) => {
      try {
        running.get(key)?.resize(size(cols, 80), size(rows, 24));
      } catch {
        // It ended while the window was being resized.
      }
    },
    kill,
    /** Closes every terminal and stops the carried distributions, so the disk can be ejected. */
    stop() {
      for (const [key, child] of [...running]) {
        if (!windows) kill(key);
        // While quitting, end the shell's processes directly: closing a ConPTY can stall the app.
        else execFile('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }, () => {});
      }
      running.clear();
      if (!windows) return;
      for (const c of carried()) {
        try {
          execFileSync('wsl.exe', ['--terminate', c.distro], { windowsHide: true, timeout: 15_000, stdio: 'ignore' });
        } catch {
          // It was never started on this computer.
        }
      }
    },
  };
}

module.exports = { createTerminals, names };
