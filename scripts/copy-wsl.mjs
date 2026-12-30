/**
 * Copies your WSL Ubuntu and Kali, with everything in them, next to Wolfras AI.
 *   node scripts/copy-wsl.mjs <Wolfras AI folder>
 * Each becomes sandbox/<name>.vhdx, which the app opens on any computer that has WSL 2.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';

if (process.platform !== 'win32') {
  console.log('Run this on Windows, on the computer that has your Ubuntu and Kali.');
  process.exit(1);
}

const env = { ...process.env, WSL_UTF8: '1' };
const wsl = (args, stdio = 'pipe') => {
  const done = spawnSync('wsl.exe', args, { env, encoding: 'utf8', stdio });
  return { ok: done.status === 0, text: `${done.stdout ?? ''}${done.stderr ?? ''}`.replace(/\0/g, '').trim() };
};
const gb = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

const rl = createInterface({ input: process.stdin, output: process.stdout });
const yes = async (question) => (await rl.question(`${question} [y/N] `)).trim().toLowerCase() === 'y';

async function main() {
  // Run from inside the app folder, the folder is already known.
  const here = resolve(import.meta.dirname, '..');
  let app = process.argv[2] ?? (existsSync(join(here, 'WolfrasAI.exe')) ? here : '');
  if (!app) app = (await rl.question('Wolfras AI folder on the flash disk (for example E:\\WolfrasAI): ')).trim().replace(/"/g, '');
  app = resolve(app);
  if (!existsSync(join(app, 'WolfrasAI.exe'))) throw new Error(`There is no Wolfras AI in ${app}. Run install-to-flash.bat first.`);

  const list = wsl(['--list', '--quiet']);
  if (!list.ok) throw new Error(`WSL did not answer:\n${list.text}`);
  const installed = list.text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^wolfras-/i.test(l));

  console.log(`
Before you start:
 - Everything inside the distribution goes on the disk: your files, saved passwords, SSH keys and tokens.
   Anyone who has the flash disk can read them.
 - A distribution is often several GB. Close your Linux windows; it is stopped while being copied.
`);
  const folder = join(app, 'sandbox');
  mkdirSync(folder, { recursive: true });
  const record = join(folder, 'wsl.json');
  let users = {};
  try {
    users = JSON.parse(readFileSync(record, 'utf8'));
  } catch {
    // First run.
  }

  for (const [key, pattern] of [['ubuntu', /^ubuntu/i], ['kali', /^kali/i]]) {
    const name = installed.find((n) => pattern.test(n));
    if (!name) {
      console.log(`No ${key} found in WSL, skipped.`);
      continue;
    }
    // Asked before stopping it: the user's name and how much space is really used.
    const user = wsl(['-d', name, '--exec', 'id', '-un']).text.split(/\r?\n/).at(-1)?.trim() ?? '';
    const used = Number(wsl(['-d', name, '-u', 'root', '--exec', 'df', '-B1', '--output=used', '/']).text.split(/\r?\n/).at(-1)) || 0;
    const target = join(folder, `${key}.vhdx`);
    const free = statfsSync(folder);
    const room = free.bavail * free.bsize;
    console.log(`\n${name}: about ${used ? gb(used) : 'an unknown size'} used; ${gb(room)} free on the disk.`);
    // A new disk file is somewhat larger than the files in it.
    if (used && used * 1.15 > room) {
      console.log('Not enough free space, skipped. Delete things you do not need (or old models) and run this again.');
      continue;
    }
    if (existsSync(target) && !(await yes(`${key}.vhdx is already on the disk. Replace it? Changes made in the flash copy are lost.`))) continue;
    else if (!existsSync(target) && !(await yes(`Copy ${name} to the disk?`))) continue;

    // A copy made earlier may still be open under its own name.
    for (const n of list.text.split(/\r?\n/).map((l) => l.trim())) {
      if (n.startsWith(`wolfras-${key}-`)) wsl(['--terminate', n]);
    }
    wsl(['--terminate', name]);
    const part = join(folder, `${key}.part.vhdx`);
    rmSync(part, { force: true });
    console.log('Copying. This can take a long time on a flash disk; do not unplug it.');
    let done = wsl(['--export', name, part, '--format', 'vhd'], 'inherit');
    if (!done.ok) done = wsl(['--export', name, part, '--vhd'], 'inherit');
    if (!done.ok || !existsSync(part)) {
      rmSync(part, { force: true });
      console.log(`Copying ${name} failed; the messages are above. Only WSL 2 distributions can be copied this way (check with: wsl -l -v; update with: wsl --update).`);
      continue;
    }
    rmSync(target, { force: true });
    renameSync(part, target);
    users[key] = { user: /^[a-z_][a-z0-9_-]*$/i.test(user) ? user : '', from: name };
    writeFileSync(record, `${JSON.stringify(users, null, 2)}\n`);
    console.log(`Done: ${target} (${gb(statSync(target).size)}).`);
  }

  console.log(`
Your computer's own Ubuntu and Kali were not changed. The two copies do not sync with them.
In the app: Terminal tab > "Ubuntu (on this disk)" or "Kali (on this disk)".
Never run "wsl --unregister wolfras-...": it deletes the copy on the flash disk.
Close Wolfras AI before unplugging. If Windows says the disk is in use, run: wsl --shutdown`);
}

try {
  await main();
} catch (error) {
  console.log(`\n${error.message}`);
  process.exitCode = 1;
} finally {
  rl.close();
}
