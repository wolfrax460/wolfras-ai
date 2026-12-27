import { useEffect, type ReactNode } from 'react';

export const Logo = () => <img src="/logo.png" alt="Wolfras AI" width={40} height={40} />;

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
