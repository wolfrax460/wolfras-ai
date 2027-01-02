/**
 * Builds the Wolfras AI desktop app into a folder.  node scripts/install.mjs pc|flash
 * Run "npm run setup && npm run build" first (the .bat files do).
 * Answers can be given ahead: WOLFRAS_DEST, WOLFRAS_MODELS, WOLFRAS_SHELLS=yes|no.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readlinkSync, renameSync, rmSync, statfsSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, parse, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';

const windows = process.platform === 'win32';
const source = resolve(import.meta.dirname, '..');
const mode = process.argv[2] === 'flash' ? 'flash' : 'pc';
const exeName = windows ? 'WolfrasAI.exe' : 'WolfrasAI';

class Stop extends Error {}
const from = (...p) => join(source, ...p);

const rl = createInterface({ input: process.stdin, output: process.stdout });
const ask = async (question, preset) => (preset ?? (await rl.question(question))).trim().replace(/^"|"$/g, '');

/** npm is a .cmd file on Windows, so it needs a shell there. Arguments here are fixed words. */
function run(command, args, cwd) {
  const done = spawnSync(command, args, { cwd, stdio: 'inherit', shell: windows && command === 'npm' });
  if (done.status !== 0) throw new Stop(`"${command} ${args.join(' ')}" failed. Read the messages above.`);
}

async function destination() {
  if (mode === 'flash' && !process.env.WOLFRAS_DEST) {
    const letter = (await ask('Flash disk drive letter (for example E): ')).slice(0, 1).toUpperCase();
    if (!/[A-Z]/.test(letter) || !existsSync(`${letter}:\\`)) throw new Stop(`There is no drive ${letter}:`);
    const info = spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Volume -DriveLetter ${letter}).FileSystem`], { encoding: 'utf8' });
    if (info.stdout?.trim() === 'FAT32') {
      throw new Stop('This disk is FAT32, which cannot hold files over 4 GB. Back it up, format it as NTFS, then run this again.');
    }
    return `${letter}:\\WolfrasAI`;
  }
  // The same drive as this project: C: is often the smallest.
  const suggested = join(parse(source).root, 'WolfrasAI');
  const given = await ask(`Install to which folder? Press Enter for ${suggested}: `, process.env.WOLFRAS_DEST);
  const dest = resolve(given || suggested);
  const inside = relative(source, dest);
  if (dest === parse(dest).root) throw new Stop('Give a folder, not a whole drive.');
  if (inside === '' || !(inside === '..' || inside.startsWith(`..${sep}`) || resolve(inside) === inside)) {
    throw new Stop('Install outside the project folder.');
  }
  return dest;
}

function refuseIfRunning(dest) {
  const exe = join(dest, exeName);
  if (!existsSync(exe)) return;
  try {
    closeSync(openSync(exe, 'r+'));
  } catch {
    throw new Stop('Wolfras AI is running from that folder. Close it, then run this again.');
  }
}

/**
 * Copies a folder. Not fs.cpSync: on Windows with Node 24 and newer it can end the whole
 * installer without a word, leaving an empty app folder.
 */
function copyTree(source, target) {
  mkdirSync(target, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const a = join(source, entry.name);
    const b = join(target, entry.name);
    if (entry.isDirectory()) copyTree(a, b);
    else if (entry.isSymbolicLink()) {
      rmSync(b, { force: true });
      symlinkSync(readlinkSync(a), b);
    } else copyFileSync(a, b);
  }
}

/** Replaces a folder, so nothing from an older version stays behind. */
function mirror(what, dest) {
  rmSync(join(dest, what), { recursive: true, force: true });
  copyTree(from(what), join(dest, what));
}

function electron(dest) {
  const desktop = from('desktop');
  run('npm', ['ci'], desktop);
  run(process.execPath, [join(desktop, 'node_modules', 'electron', 'install.js')], desktop);
  const unpacked = join(desktop, 'node_modules', 'electron', 'dist');
  if (!existsSync(join(unpacked, windows ? 'electron.exe' : 'electron'))) {
    throw new Stop(`Electron did not unpack into ${unpacked}. Delete desktop\\node_modules and data\\electron-cache, then run this again.`);
  }
  copyTree(unpacked, dest);
  const exe = join(dest, exeName);
  rmSync(exe, { force: true });
  renameSync(join(dest, windows ? 'electron.exe' : 'electron'), exe);
  if (!windows) chmodSync(exe, 0o755);
  rmSync(join(dest, 'resources', 'default_app.asar'), { force: true });
  const inner = join(dest, 'resources', 'app');
  rmSync(inner, { recursive: true, force: true });
  mkdirSync(inner, { recursive: true });
  for (const file of ['package.json', 'main.js', 'preload.js', 'terminals.js', 'icon.png']) copyFileSync(join(desktop, file), join(inner, file));
  // The terminal library. Its Windows programs come ready-made inside the package.
  copyTree(join(desktop, 'node_modules', 'node-pty'), join(inner, 'node_modules', 'node-pty'));
  copyFileSync(join(desktop, 'icon.ico'), join(dest, 'wolfras.ico'));
  return exe;
}

async function stampIcon(exe) {
  if (!windows) return;
  try {
    const { rcedit } = await import('../desktop/node_modules/rcedit/lib/index.js');
    await rcedit(exe, {
      icon: from('desktop', 'icon.ico'),
      'version-string': { ProductName: 'Wolfras AI', FileDescription: 'Wolfras AI' },
    });
  } catch (error) {
    console.log(`The app works, but its icon could not be set: ${error.message}`);
  }
}

const ggufs = (dir) => {
  try {
    return readdirSync(dir, { recursive: true }).map(String).filter((f) => f.toLowerCase().endsWith('.gguf'));
  } catch {
    return [];
  }
};

async function models(dest) {
  const folder = join(dest, 'models');
  mkdirSync(folder, { recursive: true });
  if (ggufs(folder).length) return '';
  const given = await ask('Folder that has your .gguf models (Enter to skip): ', process.env.WOLFRAS_MODELS);
  if (!given) return '';
  const found = ggufs(given);
  if (!found.length) {
    console.log(`No .gguf files in ${given}. Copy them into ${folder} later.`);
    return '';
  }
  if (mode === 'pc') {
    const copy = await ask('Copy them into the app (C), or use them where they are (U)? [U]: ', process.env.WOLFRAS_MODELS ? 'u' : undefined);
    if (copy.toLowerCase() !== 'c') return resolve(given);
  }
  const { bavail, bsize } = statfsSync(folder);
  console.log(`Copying ${found.length} model file(s). Large models take a while. ${(bavail * bsize / 1024 ** 3).toFixed(1)} GB free.`);
  for (const file of found) {
    mkdirSync(dirname(join(folder, file)), { recursive: true });
    copyFileSync(join(given, file), join(folder, file));
  }
  return '';
}

async function settings(dest, modelsDir) {
  const file = join(dest, '.env');
  if (existsSync(file)) return;
  console.log('\nMay the AI run PowerShell, Ubuntu and Kali commands on the computer?');
  console.log('There is no sandbox there. You approve each command before it runs.');
  const allow = /^y/i.test(await ask('Allow? (y/N): ', process.env.WOLFRAS_SHELLS));
  const lines = [`ALLOW_HOST_SHELL=${allow}`];
  if (modelsDir) lines.push(`MODELS_DIR=${modelsDir}`);
  writeFileSync(file, `${lines.join('\n')}\n`);
}

function shortcuts(dest, exe) {
  if (!windows) return;
  // Paths go in as environment variables, so no character in them is read as PowerShell.
  const script = `
    $shell = New-Object -ComObject WScript.Shell
    foreach ($folder in [Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs')) {
      $link = $shell.CreateShortcut((Join-Path $folder 'Wolfras AI.lnk'))
      $link.TargetPath = $env:WAI_EXE
      $link.WorkingDirectory = $env:WAI_DIR
      $link.IconLocation = (Join-Path $env:WAI_DIR 'wolfras.ico')
      $link.Save()
    }`;
  const done = spawnSync('powershell', ['-NoProfile', '-Command', script], {
    stdio: 'inherit',
    env: { ...process.env, WAI_EXE: exe, WAI_DIR: dest },
  });
  console.log(done.status === 0 ? 'Added "Wolfras AI" to the desktop and Start menu.' : `No shortcut was made. Open ${exe}`);
}

async function main() {
  for (const built of ['server/dist/index.js', 'web/dist/index.html']) {
    if (!existsSync(from(built))) throw new Stop('Run make-portable.bat first.');
  }
  const engineFolder = readdirSync(source).find((f) => f.startsWith('llama-'));
  const dest = await destination();
  refuseIfRunning(dest);
  mkdirSync(dest, { recursive: true });

  console.log(`\nBuilding the app in ${dest} ...`);
  const exe = electron(dest);
  await stampIcon(exe);
  mirror(join('server', 'dist'), dest);
  mirror(join('server', 'node_modules'), dest);
  mirror(join('web', 'dist'), dest);
  // The "My browser" extension, loaded from here into Chrome or Edge.
  mirror('extension', dest);
  for (const file of ['package.json', 'package-lock.json']) copyFileSync(from('server', file), join(dest, 'server', file));
  run('npm', ['prune', '--omit=dev'], join(dest, 'server'));
  if (engineFolder) copyTree(from(engineFolder), join(dest, 'engine'));
  else console.log('No llama.cpp folder found: only external APIs will work.');
  copyTree(from('scripts'), join(dest, 'scripts'));
  if (existsSync(from('runtime'))) copyTree(from('runtime'), join(dest, 'runtime'));
  for (const file of ['start-wolfras.bat', 'start-in-windows-sandbox.bat', 'setup-linux-sandbox.bat', 'setup-wsl.bat', 'copy-wsl-to-flash.bat', 'wolfras.bat', 'README.md', 'LICENSE', '.env.example']) {
    copyFileSync(from(file), join(dest, file));
  }

  await settings(dest, await models(dest));
  if (mode === 'pc') shortcuts(dest, exe);
  else if (windows) writeFileSync(join(parse(dest).root, 'Start Wolfras AI.bat'), '@start "" "%~dp0WolfrasAI\\WolfrasAI.exe"\r\n');

  console.log(mode === 'pc' ? `\nDone. Open "Wolfras AI" from the desktop.` : `\nDone. Open "Start Wolfras AI" on the flash disk.`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Stop ? error.message : error);
  process.exitCode = 1;
} finally {
  rl.close();
}
