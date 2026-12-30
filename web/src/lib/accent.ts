/** The accent colour: ready-made pairs, or any six-digit hex the user types. */
export const DEFAULT_ACCENT = '#c6613f';

export const ACCENTS = [
  { name: 'Rust (default)', color: DEFAULT_ACCENT, light: '#e08a68' },
  { name: 'Violet', color: '#5b46e5', light: '#8b7cff' },
  { name: 'Ocean blue', color: '#1e6af5', light: '#5b9cff' },
  { name: 'Emerald', color: '#0e9d6a', light: '#4ade9a' },
  { name: 'Crimson', color: '#d71c46', light: '#f0617e' },
];

export const isHex = (value: string) => /^#[0-9a-f]{6}$/i.test(value);

export function accentVariables(value: string): Record<string, string> {
  const color = isHex(value) ? value.toLowerCase() : DEFAULT_ACCENT;
  const [r, g, b] = [1, 3, 5].map((at) => {
    const c = parseInt(color.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  // White text, unless the colour is so pale that it could not be read.
  const pale = 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4;
  return {
    '--accent': color,
    '--accent-light': ACCENTS.find((a) => a.color === color)?.light ?? `color-mix(in srgb, ${color} 70%, white)`,
    '--accent-contrast-text': pale ? '#111111' : '#ffffff',
  };
}
