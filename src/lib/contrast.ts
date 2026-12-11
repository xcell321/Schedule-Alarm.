// WCAG contrast-ratio math (R5-D5): relative luminance per WCAG 2.1,
// ratio = (L1 + 0.05) / (L2 + 0.05). Text needs ≥ 4.5:1, non-text
// indicators (e.g. the month-grid event dot) need ≥ 3:1.

function channelLuminance(hex: string, index: number): number {
  const v = parseInt(hex.slice(index, index + 2), 16) / 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(hex: string): number {
  const h = hex.replace('#', '');
  return (
    0.2126 * channelLuminance(h, 0) +
    0.7152 * channelLuminance(h, 2) +
    0.0722 * channelLuminance(h, 4)
  );
}

/** WCAG contrast ratio between two `#RRGGBB` colours, rounded to 2 decimals. */
export function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  return Math.round(ratio * 100) / 100;
}
