import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createShell, distroNames, wslPath } from '../src/agent/shell.js';
import { createAgent } from '../src/agent/tools.js';
import { Workspace } from '../src/agent/workspace.js';
import { loadConfig } from '../src/config.js';

const dir = mkdtempSync(join(tmpdir(), 'wai-shell-'));
const files = new Workspace(join(dir, 'ws'));
const make = (extra: object) => createShell({ root: dir, allowHostShell: false, timeoutSeconds: 5, ...extra }, files);

describe('which shells are offered', () => {
  it('none on a PC until the Linux sandbox is set up, and never host PowerShell by default', () => {
    expect(make({ platform: 'win32', user: 'me' }).targets()).toEqual([]);
    mkdirSync(join(dir, 'wsl'), { recursive: true });
    writeFileSync(join(dir, 'wsl', 'ext4.vhdx'), '');
    const shell = make({ platform: 'win32', user: 'me' });
    expect(shell.targets()).toEqual(['linux']);
    expect(() => shell.choose('windows')).toThrow(/not available/);
  });
  it('PowerShell inside Windows Sandbox, counted as sandboxed', () => {
    const shell = make({ platform: 'win32', user: 'WDAGUtilityAccount' });
    expect(shell.targets()).toEqual(['windows', 'cmd']);
    expect(shell.sandboxed('windows')).toBe(true);
  });
  it('host PowerShell only when allowed, and never counted as sandboxed', () => {
    const shell = make({ platform: 'win32', user: 'me', allowHostShell: true });
    expect(shell.targets()).toContain('windows');
    expect(shell.sandboxed('windows')).toBe(false);
  });
});

describe('Ubuntu and Kali in WSL', () => {
  const distros = () => ['Ubuntu-24.04', 'kali-linux', 'wolfras-e', 'docker-desktop'];
  it('offered only when the owner allows host shells, and never counted as sandboxed', () => {
    expect(make({ platform: 'win32', user: 'me', distros }).targets()).not.toContain('kali');
    const shell = make({ platform: 'win32', user: 'me', allowHostShell: true, distros });
    expect(shell.targets()).toEqual(expect.arrayContaining(['ubuntu', 'kali']));
    expect(shell.sandboxed('ubuntu')).toBe(false);
    expect(shell.choose('kali')).toBe('kali');
  });
  it('not offered when not installed', () => {
    expect(make({ platform: 'win32', user: 'me', allowHostShell: true, distros: () => [] }).targets()).not.toContain('ubuntu');
  });
  it('offers the copies carried next to the app, even with no distro installed', () => {
    const root = mkdtempSync(join(tmpdir(), 'wai-disk-'));
    mkdirSync(join(root, 'sandbox'));
    writeFileSync(join(root, 'sandbox', 'kali.vhdx'), '');
    const shell = createShell({ root, allowHostShell: true, timeoutSeconds: 5, platform: 'win32', user: 'me', distros: () => [] }, files);
    expect(shell.targets()).toContain('kali');
    expect(shell.targets()).not.toContain('ubuntu');
    expect(shell.sandboxed('kali')).toBe(false);
  });
  it('reads both forms of the distro list', () => {
    expect(distroNames('\uFFFD\uFFFDU\0b\0u\0n\0t\0u\0\r\0\n\0')).toEqual(['Ubuntu']);
  });
  it('turns a Windows folder into its WSL path', () => {
    expect(wslPath('E:\\WolfrasAI\\data\\my site')).toEqual({ drive: 'e', path: '/mnt/e/WolfrasAI/data/my site' });
    expect(() => wslPath('\\\\server\\share')).toThrow(/drive letter/);
  });
});

describe('running commands', () => {
  const shell = make({ platform: 'linux', allowHostShell: true, timeoutSeconds: 1 });
  it('runs in the workspace without the server secrets', async () => {
    process.env.TEST_API_KEY = 'sk-hidden';
    const out = await shell.run('linux', 'echo "[$TEST_API_KEY]"; pwd', false);
    expect(out).toContain('[]');
    expect(out).toContain('ws');
    expect(out).toContain('exit code 0');
  });
  it('stops long commands', async () => {
    expect(await shell.run('linux', 'sleep 30', false)).toContain('stopped after 1s');
  });
  it('handles background commands', async () => {
    expect(await shell.run('linux', 'echo up; sleep 30', true)).toContain('id 1');
    await new Promise((r) => setTimeout(r, 300));
    expect(shell.output('1')).toContain('up');
    expect(shell.stop('1')).toContain('stopped');
  });
});

describe('agent context', () => {
  it('includes notes and skills from the workspace, and hides the shell when there is none', async () => {
    const agent = createAgent(loadConfig({ DATA_DIR: dir, WORKSPACE_DIR: join(dir, 'agent') }));
    await agent.call('remember', { fact: 'likes wolves' }, true);
    await agent.call('write_file', { path: 'skills/howl/SKILL.md', content: '---\nname: howl\ndescription: how to howl\n---\n' }, false);
    expect(agent.context()).toContain('likes wolves');
    expect(agent.context()).toContain('how to howl');
    expect(agent.definitions().map((d) => d.function.name)).not.toContain('run_command');
    await expect(agent.call('remember', { fact: 'x' }, false)).rejects.toThrow(/approved/);
  });
});
