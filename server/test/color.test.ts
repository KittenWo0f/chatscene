import { describe, expect, it } from 'vitest';
import { ensureReadableColor } from '@chatscene/shared';

function relativeLuminance(hex: string): number {
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

describe('ensureReadableColor', () => {
  it('returns fallback for missing or invalid color', () => {
    expect(ensureReadableColor(undefined)).toBe('#ffffff');
    expect(ensureReadableColor('red', '#f3f4f6')).toBe('#f3f4f6');
    expect(ensureReadableColor('#123', '#f3f4f6')).toBe('#f3f4f6');
  });

  it('keeps bright colors untouched', () => {
    expect(ensureReadableColor('#ff69b4')).toBe('#ff69b4');
    expect(ensureReadableColor('#00ff7f')).toBe('#00ff7f');
  });

  it('lightens dark colors to reach target luminance while returning valid hex', () => {
    for (const dark of ['#000000', '#0000ff', '#1a0826', '#220000']) {
      const adjusted = ensureReadableColor(dark);
      expect(adjusted).toMatch(/^#[0-9a-f]{6}$/i);
      expect(relativeLuminance(adjusted)).toBeGreaterThanOrEqual(0.34);
    }
  });
});
