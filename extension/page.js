// Functions run inside the shared page. Each is sent there on its own, so it uses nothing from outside itself.

/** The same numbered list the built-in browser returns. A field's value is never used as its label. */
export function injectedSnapshot() {
  const found = [...document.querySelectorAll('a[href],button,input,textarea,select,[role=button],[role=link]')]
    .filter((el) => el.getClientRects().length && el.type !== 'hidden').slice(0, 60);
  document.querySelectorAll('[data-wolf]').forEach((el) => el.removeAttribute('data-wolf'));
  const items = found.map((el, i) => {
    el.setAttribute('data-wolf', String(i + 1));
    const tag = el.tagName.toLowerCase();
    const caption = tag === 'input' && ['button', 'submit', 'reset'].includes(el.type) ? el.value : '';
    const inner = tag === 'input' || tag === 'textarea' ? '' : el.innerText;
    const label = el.getAttribute('aria-label') || inner || el.placeholder || el.name || caption || '';
    return '[' + (i + 1) + '] ' + tag + (el.type ? ':' + el.type : '') + ' ' + String(label).trim().replace(/\s+/g, ' ').slice(0, 80);
  });
  // The address of the document that was actually read, not of one still on its way.
  return { url: location.href, title: document.title, text: (document.body?.innerText || '').slice(0, 4000), items: items.join('\n') };
}

/** Leaves a note that only the page being left will have. */
export function injectedLeaving(set) {
  if (set) globalThis.wolfrasLeaving = true;
  return globalThis.wolfrasLeaving === true;
}

export function injectedAct({ kind, ref, text, submit }) {
  const el = document.querySelector('[data-wolf="' + Number(ref) + '"]');
  if (!el) return { error: 'No element with that number. Read the page again.' };
  el.scrollIntoView({ block: 'center' });
  if (kind === 'click') {
    el.click();
    return {};
  }
  const hint = (el.getAttribute('autocomplete') || '') + ' ' + (el.name || '') + ' ' + (el.id || '');
  if (el.type === 'password' || /passw|cc-|cvv|cvc|one-time-code/i.test(hint)) {
    return { error: 'The AI does not type passwords, card details or sign-in codes. The owner types those.' };
  }
  const field = el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'file', 'button', 'submit', 'reset', 'image'].includes(el.type));
  if (!field) return { error: 'That element is not a text field.' };
  el.focus();
  // The browser's own setter, so pages that track their fields notice the change.
  const prototype = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value').set.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  if (submit) {
    const key = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
    const unhandled = el.dispatchEvent(new KeyboardEvent('keydown', key));
    // A script's key press does not send a form by itself.
    if (unhandled && el.tagName === 'INPUT') el.form?.requestSubmit();
    el.dispatchEvent(new KeyboardEvent('keyup', key));
  }
  return {};
}

/** A label on the shared page. It sits in a shadow root, so it is not part of the text the AI reads. */
export function injectedMark(on) {
  document.getElementById('wolfras-shared')?.remove();
  if (!on) return;
  const host = document.createElement('div');
  host.id = 'wolfras-shared';
  const label = document.createElement('div');
  label.textContent = 'This tab is shared with Wolfras AI';
  label.style.cssText = 'position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;'
    + 'background:#c4613f;color:#fff;font:600 12px system-ui,sans-serif;padding:3px 12px;border-radius:0 0 8px 8px';
  host.attachShadow({ mode: 'closed' }).append(label);
  document.documentElement.append(host);
}
