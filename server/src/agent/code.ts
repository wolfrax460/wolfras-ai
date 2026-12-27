/**
 * Runs model-written JavaScript in QuickJS compiled to WebAssembly. The code has no
 * network, no processes and no host objects: only console and the workspace files.
 */
import { getQuickJS, shouldInterruptAfterDeadline } from 'quickjs-emscripten';
import type { Workspace } from './workspace.js';

export async function runCode(code: string, files: Workspace, timeoutMs = 5000): Promise<string> {
  const vm = (await getQuickJS()).newContext();
  const out: string[] = [];
  try {
    vm.runtime.setMemoryLimit(64 * 1024 * 1024);
    vm.runtime.setMaxStackSize(1024 * 1024);
    vm.runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + timeoutMs));

    const define = (target: typeof vm.global, name: string, fn: (...args: unknown[]) => string | void) => {
      vm.newFunction(name, (...handles) => {
        try {
          const result = fn(...handles.map((h) => vm.dump(h) as unknown));
          return result === undefined ? vm.undefined : vm.newString(result);
        } catch (error) {
          return { error: vm.newError((error as Error).message) };
        }
      }).consume((f) => vm.setProp(target, name, f));
    };
    const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
    const consoleObject = vm.newObject();
    for (const name of ['log', 'info', 'warn', 'error']) {
      define(consoleObject, name, (...args) => {
        if (out.length < 500) out.push(args.map(show).join(' '));
      });
    }
    vm.setProp(vm.global, 'console', consoleObject);
    consoleObject.dispose();
    define(vm.global, 'readFile', (name) => files.read(String(name)));
    define(vm.global, 'writeFile', (name, text) => void files.write(String(name), String(text)));
    define(vm.global, 'listFiles', () => files.search());

    const result = vm.evalCode(code);
    if (result.error) {
      const error = vm.dump(result.error) as { name?: string; message?: string };
      result.error.dispose();
      out.push(`Error: ${error?.message ?? String(error)}`);
    } else {
      const value = vm.dump(result.value) as unknown;
      result.value.dispose();
      if (value !== undefined) out.push(`=> ${show(value)}`);
    }
  } finally {
    vm.dispose();
  }
  return out.join('\n').slice(0, 8000) || '(no output)';
}
