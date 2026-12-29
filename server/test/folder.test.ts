import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAgent } from '../src/agent/tools.js';
import { loadConfig } from '../src/config.js';

const base = mkdtempSync(join(tmpdir(), 'wai-folder-'));
const data = join(base, 'data');
const project = join(base, 'project');
mkdirSync(join(project, 'node_modules'), { recursive: true });
writeFileSync(join(project, 'app.js'), Array.from({ length: 3000 }, (_, i) => `line ${i + 1}`).join('\n'));
writeFileSync(join(project, 'node_modules', 'dep.js'), 'x');
const agent = createAgent(loadConfig({ DATA_DIR: data }));

describe('working folder', () => {
  it('refuses a drive, a missing folder and anything holding the keys', () => {
    for (const bad of [parse(base).root, join(base, 'nope'), 'relative', data, base]) {
      expect(() => agent.setFolder(bad), bad).toThrow();
    }
  });
  it('works in the picked folder and asks before changing it', async () => {
    expect(agent.needsApproval('write_file', {})).toBe(false);
    agent.setFolder(project);
    expect(agent.needsApproval('write_file', {})).toBe(true);
    expect(agent.needsApproval('run_code', {})).toBe(true);
    await agent.call('edit_file', { path: 'app.js', old_text: 'line 3000', new_text: 'the end' }, true);
    expect(readFileSync(join(project, 'app.js'), 'utf8')).toMatch(/the end$/);
    expect(await agent.call('list_files', {}, false)).toBe('app.js');
    const first = await agent.call('read_file', { path: 'app.js' }, false);
    const next = Number(/from_line (\d+)/.exec(first)![1]);
    expect(await agent.call('read_file', { path: 'app.js', from_line: next }, false)).toContain(`line ${next + 1}`);
    agent.setFolder('');
    expect(agent.folder()).toBe('');
  });
});

describe('a folder for each chat', () => {
  it('is made under the default folder, needs no asking, and keeps a copy of the chat', async () => {
    const base = mkdtempSync(join(tmpdir(), 'wai-chats-'));
    const agent = createAgent(loadConfig({ DATA_DIR: join(base, 'data') }));
    const folder = agent.createFolder('abc123def', 'Build: a <site>?');
    expect(folder.replace(/\\/g, '/')).toContain('workspace/wolfras-workspaces/Build a site abc123');
    await agent.within(folder, async () => {
      expect(agent.needsApproval('write_file', {})).toBe(false);
      await agent.call('write_file', { path: 'a.txt', content: 'x' }, false);
      expect(agent.transcript('abc123def', 'Build', '# Build')).toMatch(/^wolfras-chats\//);
    });
    expect(existsSync(join(folder, 'a.txt'))).toBe(true);
  });
  it('still refuses the app itself', () => {
    const base = mkdtempSync(join(tmpdir(), 'wai-chats-'));
    const agent = createAgent(loadConfig({ DATA_DIR: join(base, 'data') }));
    mkdirSync(join(base, 'data'), { recursive: true });
    expect(() => agent.within(join(base, 'data'), () => 1)).toThrow(/overlaps/);
  });
});
