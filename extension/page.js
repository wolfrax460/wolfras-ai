// Functions run inside the shared page. Each is sent there on its own, so it uses nothing from outside itself.

/** The numbered list both browsers return. A field's value is never used as its label. */
export function injectedSnapshot({ start = 0, from = 0, frames = true } = {}) {
  const selector = 'a[href],button,input,textarea,select,summary,[contenteditable]:not([contenteditable="false"]),[onclick],[tabindex]:not([tabindex="-1"]),'
    + ['button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option', 'slider'].map((r) => '[role=' + r + ']').join(',');
  // The document, every open shadow root and, when asked, frames of the same site.
  const roots = [document];
  for (let i = 0; i < roots.length; i++) {
    for (const el of roots[i].querySelectorAll('*')) {
      if (el.shadowRoot) roots.push(el.shadowRoot);
      if (frames && el.tagName === 'IFRAME' && el.contentDocument) roots.push(el.contentDocument);
    }
  }
  roots.forEach((r) => r.querySelectorAll('[data-wolf]').forEach((el) => el.removeAttribute('data-wolf')));
  const isField = (el) => el.tagName === 'TEXTAREA' || el.isContentEditable || el.getAttribute('role') === 'textbox'
    || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'hidden'].includes(el.type));
  const shown = (el) => (el.tagName === 'INPUT' && el.type === 'file')
    || (el.type !== 'hidden' && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
  const inView = (el) => {
    const box = el.getBoundingClientRect();
    return box.bottom > 0 && box.top < innerHeight;
  };
  // Fields first, then what is on screen, so a long sidebar cannot push the message box off the list.
  const found = roots.flatMap((r) => [...r.querySelectorAll(selector)]).filter(shown)
    .sort((a, b) => (isField(b) - isField(a)) || (inView(b) - inView(a))).slice(0, 150);
  const items = found.map((el, i) => {
    const ref = start + i + 1;
    el.setAttribute('data-wolf', String(ref));
    const tag = el.tagName.toLowerCase();
    const caption = tag === 'input' && ['button', 'submit', 'reset'].includes(el.type) ? el.value : '';
    const inner = tag === 'input' || tag === 'textarea' || el.isContentEditable ? '' : el.innerText;
    const label = el.getAttribute('aria-label') || inner || el.placeholder || el.getAttribute('data-placeholder')
      || el.getAttribute('aria-placeholder') || el.title || el.name || caption || '';
    const kind = el.isContentEditable ? ':editable' : el.type ? ':' + el.type : el.getAttribute('role') ? ':' + el.getAttribute('role') : '';
    return '[' + ref + '] ' + tag + kind + ' ' + String(label).trim().replace(/\s+/g, ' ').slice(0, 80);
  });
  const all = document.body?.innerText || '';
  const more = all.length > from + 8000 ? '\n[more text: browser_read with from ' + (from + 8000) + ']' : '';
  // The address of the document that was actually read, not of one still on its way.
  return { url: location.href, title: document.title, text: all.slice(from, from + 8000) + more, items: items.join('\n'), count: found.length };
}

/** Leaves a note that only the page being left will have. */
export function injectedLeaving(set) {
  if (set) globalThis.wolfrasLeaving = true;
  return globalThis.wolfrasLeaving === true;
}

export function injectedAct({ kind, ref, direction, amount }) {
  const secret = (node) => !!node && (node.type === 'password'
    || /passw|cc-|cvv|cvc|one-time-code/i.test([node.getAttribute?.('autocomplete'), node.name, node.id].join(' ')));
  const find = (root) => {
    const hit = root.querySelector('[data-wolf="' + Number(ref) + '"]');
    if (hit) return hit;
    for (const el of root.querySelectorAll('*')) {
      const inner = el.shadowRoot || (el.tagName === 'IFRAME' && el.contentDocument);
      const found = inner && find(inner);
      if (found) return found;
    }
    return null;
  };
  const el = ref ? find(document) : null;
  if (ref && !el) return { error: 'No element with that number. Read the page again.' };
  if (kind === 'scroll') {
    const by = (direction === 'up' ? -1 : 1) * (amount || 0.8) * innerHeight;
    // Chat apps scroll a box inside the page, not the page itself.
    let box = el || document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    while (box && !(box.scrollHeight > box.clientHeight + 5 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
    (box || window).scrollBy(0, by);
    return {};
  }
  el?.scrollIntoView({ block: 'center' });
  if (kind === 'click') {
    el.click();
    return {};
  }
  if (kind === 'guard') {
    // Keys must not type into a password or card field.
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement || active?.contentDocument?.activeElement) active = active.shadowRoot?.activeElement || active.contentDocument.activeElement;
    if (el) { el.focus(); active = el; }
    return secret(active) ? { error: 'The AI does not type passwords, card details or sign-in codes. The owner types those.' } : {};
  }
  if (secret(el)) return { error: 'The AI does not type passwords, card details or sign-in codes. The owner types those.' };
  el.focus();
  if (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'file', 'button', 'submit', 'reset', 'image'].includes(el.type))) el.select();
  else if (el.isContentEditable) el.ownerDocument.execCommand('selectAll');
  else return { error: 'That element is not a text field.' };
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
