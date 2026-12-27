/** Opens the app in its own window once the server is up, already signed in. */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { KeyStore } from './keys.js';

export const LOCAL_KEY_NAME = 'this-computer';

export function appUrl(port: number, key: string): string {
  // After "#", so the key is never sent to a server or written to a log.
  return `http://127.0.0.1:${port}/#key=${key}`;
}

/** A new admin key for this start. The one from the last start stops working. */
export function localKey(dataDir: string): string {
  const store = new KeyStore(dataDir);
  store.remove(LOCAL_KEY_NAME);
  return store.create(LOCAL_KEY_NAME, true).key;
}

export function openApp(url: string, dataDir: string): void {
  const run = (file: string, args: string[]) => {
    const child = spawn(file, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => console.log(`Open this address yourself: ${url}`));
    child.unref();
  };
  if (process.platform !== 'win32') return console.log(`Open ${url}`);
  const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]
    .flatMap((base) => (base ? [join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe')] : []))
    .find(existsSync);
  // Its own profile keeps the chats in the data folder, not on the computer.
  if (edge) run(edge, [`--user-data-dir=${join(dataDir, 'app-profile')}`, '--no-first-run', `--app=${url}`]);
  else run('cmd.exe', ['/c', 'start', '', url]);
}
