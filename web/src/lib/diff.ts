/** A line diff for the Code panel. */
export interface Line {
  kind: ' ' | '+' | '-' | '…';
  text: string;
}

export function diff(before: string, after: string): Line[] {
  const a = before ? before.split('\n') : [];
  const b = after ? after.split('\n') : [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);

  const middle: Line[] = [];
  if (x.length * y.length > 4_000_000) {
    middle.push(...x.map((text): Line => ({ kind: '-', text })), ...y.map((text): Line => ({ kind: '+', text })));
  } else {
    // Longest common subsequence, filled from the end.
    const table = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) {
        table[i]![j] = x[i] === y[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) middle.push({ kind: ' ', text: x[i++]! }), j++;
      else if (i < x.length && (j >= y.length || table[i + 1]![j]! >= table[i]![j + 1]!)) middle.push({ kind: '-', text: x[i++]! });
      else middle.push({ kind: '+', text: y[j++]! });
    }
  }

  const same = (text: string): Line => ({ kind: ' ', text });
  const all = [...a.slice(0, start).map(same), ...middle, ...a.slice(a.length - end).map(same)];
  // Keep two unchanged lines around each change.
  const near = all.map((_, i) => all.slice(Math.max(0, i - 2), i + 3).some((l) => l.kind !== ' '));
  const out: Line[] = [];
  all.forEach((line, i) => {
    if (near[i]) out.push(line);
    else if (out.at(-1)?.kind !== '…') out.push({ kind: '…', text: '' });
  });
  return out;
}
