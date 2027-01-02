// What "My browser" does through the debugging permission. `send` is one DevTools command on the shared tab.
const CODES = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, Space: 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
const MODIFIERS = { alt: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, shift: 8 };

export async function pressKey(send, combo) {
  const parts = String(combo).split('+');
  const name = parts.pop() || '+';
  const modifiers = parts.reduce((sum, p) => sum | (MODIFIERS[p.toLowerCase()] || 0), 0);
  const shortcut = modifiers & 6;
  const letter = name.length === 1 ? name.toUpperCase() : '';
  const text = shortcut ? '' : name === 'Enter' ? '\r' : name === 'Space' ? ' ' : name.length === 1 ? name : '';
  const key = {
    key: name === 'Space' ? ' ' : name,
    code: /[A-Z]/.test(letter) ? 'Key' + letter : name,
    windowsVirtualKeyCode: CODES[name] || (/[A-Z0-9]/.test(letter) ? letter.charCodeAt(0) : 0),
    modifiers,
  };
  const commands = shortcut && letter === 'A' ? ['selectAll'] : [];
  await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...key, text, commands });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
}

/** The field is already focused with its old text selected. */
export async function typeText(send, text, submit) {
  const lines = String(text).split('\r').join('').split('\n');
  if (!text) await pressKey(send, 'Delete');
  for (let i = 0; i < lines.length; i++) {
    if (i) await pressKey(send, 'Shift+Enter');
    if (lines[i]) await send('Input.insertText', { text: lines[i] });
  }
  if (submit) await pressKey(send, 'Enter');
}

export async function screenshot(send) {
  const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 50 });
  return 'data:image/jpeg;base64,' + data;
}

const find = (ref) => `(function find(root) {
  const hit = root.querySelector('[data-wolf="${Number(ref)}"]');
  if (hit) return hit;
  for (const el of root.querySelectorAll('*')) {
    const inner = el.shadowRoot || (el.tagName === 'IFRAME' && el.contentDocument);
    const found = inner && find(inner);
    if (found) return found;
  }
  return null;
})(document)`;

/** `chooser` resolves when the page asks for a file, for a button that opens the picker. */
export async function upload(send, chooser, ref, path) {
  const { result } = await send('Runtime.evaluate', { expression: find(ref) });
  if (!result.objectId) throw new Error('No element with that number. Read the page again.');
  const { node } = await send('DOM.describeNode', { objectId: result.objectId });
  if (node.nodeName === 'INPUT' && node.attributes.join(' ').includes('type file')) {
    return send('DOM.setFileInputFiles', { files: [path], objectId: result.objectId });
  }
  await send('Page.enable');
  await send('Page.setInterceptFileChooserDialog', { enabled: true });
  const opened = chooser();
  await send('Runtime.callFunctionOn', { objectId: result.objectId, functionDeclaration: 'function () { this.click(); }', userGesture: true });
  const { backendNodeId } = await opened;
  await send('DOM.setFileInputFiles', { files: [path], backendNodeId });
}
