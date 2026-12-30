import { useEffect, type ReactNode } from 'react';

export const Logo = () => (
  <svg className="logo" role="img" aria-label="Wolfras AI" viewBox="105 160 296 191" width={32} height={22}>
    <path fill="var(--logo-ink)" d="M107 162h60l29 111 26-94 28 86-26 84h-54z" />
    <path fill="#c6613f" d="M223 162h60l29 111 28-111h59l-59 187h-58z" />
  </svg>
);

export function Toggle(props: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button" role="switch" aria-checked={props.checked} aria-label={props.label} disabled={props.disabled}
      className={`toggle ${props.checked ? 'on' : ''}`} onClick={() => props.onChange(!props.checked)}
    >
      <span />
    </button>
  );
}

export function Row(props: { title: string; help?: ReactNode; children: ReactNode }) {
  return (
    <div className="row">
      <div>
        <div className="row-title">{props.title}</div>
        {props.help && <div className="help">{props.help}</div>}
      </div>
      {props.children}
    </div>
  );
}

export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  // Plain-HTTP pages have no clipboard API.
  const area = document.createElement('textarea');
  area.value = text;
  document.body.append(area);
  area.select();
  document.execCommand('copy');
  area.remove();
}

/** Closes a popover when the user clicks elsewhere or presses Escape. */
export function useDismiss(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const click = (e: Event) => {
      if (!(e.target as Element).closest('.popover-anchor')) close();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close();
    addEventListener('pointerdown', click);
    addEventListener('keydown', key);
    return () => {
      removeEventListener('pointerdown', click);
      removeEventListener('keydown', key);
    };
  }, [open, close]);
}
