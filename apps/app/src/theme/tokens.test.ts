import { describe, expect, it } from 'vitest';

import { AA_LARGE_TEXT, AA_NORMAL_TEXT, contrastRatio } from './contrast';
import { colors, fontFamily, maxFontScale, radius, sizing, spacing, typography } from './tokens';

describe('brand colors', () => {
  it('pins the four FORMS palette colors from the designer', () => {
    expect(colors.yellow).toBe('#EDD27A');
    expect(colors.brick[500]).toBe('#B0362C');
    expect(colors.brown).toBe('#3A2E26');
    expect(colors.brightBrick).toBe('#E0513F');
  });

  it('keeps surfaces clean: no channel strays far enough to read as a tint', () => {
    for (const hex of Object.values(colors.neutral)) {
      const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      expect(Math.max(...channels) - Math.min(...channels)).toBeLessThanOrEqual(16);
    }
  });

  it('never uses card yellow as a surface', () => {
    for (const surface of [colors.background, colors.surfaceMuted, colors.surfaceDark]) {
      expect(surface).not.toBe(colors.yellow);
    }
  });
});

describe('contrast rules', () => {
  const pairs: [string, string, string][] = [
    ['primary text on the field', colors.textPrimary, colors.background],
    ['primary text on muted surface', colors.textPrimary, colors.surfaceMuted],
    ['secondary text on the field', colors.textSecondary, colors.background],
    ['secondary text on muted surface', colors.textSecondary, colors.surfaceMuted],
    ['tertiary text on the field', colors.textTertiary, colors.background],
    ['tertiary text on muted surface', colors.textTertiary, colors.surfaceMuted],
    ['primary button label', colors.onAction, colors.action],
    ['pressed primary button label', colors.onAction, colors.actionPressed],
    ['small action text on the field', colors.action, colors.background],
    ['secondary button label', colors.onDark, colors.surfaceDark],
    ['pressed secondary button label', colors.onDark, colors.neutral[700]],
    ['muted text on dark sections', colors.onDarkMuted, colors.surfaceDark],
    ['text on raised dark controls', colors.onDark, colors.surfaceDarkRaised],
    ['muted text on raised dark controls', colors.onDarkMuted, colors.surfaceDarkRaised],
    ['failure text on the field', colors.danger, colors.background],
    ['failure text on muted surface', colors.danger, colors.surfaceMuted],
    ['text on failure fill', colors.onAction, colors.danger],
  ];

  it.each(pairs)('passes AA normal text: %s', (_name, fg, bg) => {
    expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
  });

  it('keeps disabled button labels readable (exempt from AA, held to large-text contrast)', () => {
    expect(contrastRatio(colors.textTertiary, colors.border)).toBeGreaterThanOrEqual(AA_LARGE_TEXT);
  });

  it('passes AA large text for bright brick accents on dark', () => {
    expect(contrastRatio(colors.accentOnDark, colors.surfaceDark)).toBeGreaterThanOrEqual(
      AA_LARGE_TEXT,
    );
  });

  it('keeps the guard and the leg apart in the 3D view', () => {
    expect(contrastRatio(colors.yellow, colors.modelLeg)).toBeGreaterThanOrEqual(AA_LARGE_TEXT);
    expect(contrastRatio(colors.modelLeg, colors.surfaceDark)).toBeGreaterThanOrEqual(
      AA_LARGE_TEXT,
    );
  });

  it('keeps the failure color visibly distinct from the brand brick', () => {
    expect(contrastRatio(colors.danger, colors.brick[500])).toBeGreaterThanOrEqual(1.5);
  });
});

describe('radius', () => {
  it('is a single small value (rectangles, not pills)', () => {
    expect(radius).toBeGreaterThan(0);
    expect(radius).toBeLessThanOrEqual(8);
  });
});

describe('spacing scale', () => {
  it('is strictly increasing and covers the expected steps', () => {
    const steps = Object.values(spacing);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(new Set(steps).size).toBe(steps.length); // no duplicate steps
    expect(Object.keys(spacing)).toEqual(['xs', 'sm', 'md', 'lg', 'xl', 'xxl', 'xxxl']);
  });
});

describe('typography', () => {
  it('uses Outfit for display/heading levels and Manrope for body levels', () => {
    expect(typography.display.fontFamily).toBe(fontFamily.display);
    expect(typography.h1.fontFamily).toContain('Outfit');
    expect(typography.h2.fontFamily).toContain('Outfit');
    expect(typography.h3.fontFamily).toContain('Outfit');
    expect(typography.body.fontFamily).toContain('Manrope');
    expect(typography.bodySmall.fontFamily).toContain('Manrope');
    expect(typography.caption.fontFamily).toContain('Manrope');
    expect(typography.button.fontFamily).toContain('Manrope');
  });

  it('has a large jump between body text and the smallest heading', () => {
    expect(typography.h3.fontSize - typography.body.fontSize).toBeGreaterThanOrEqual(4);
    expect(typography.display.fontSize - typography.h1.fontSize).toBeGreaterThanOrEqual(8);
  });
});

describe('sizing', () => {
  it('keeps every touch target at 44 pt or more', () => {
    expect(sizing.hitTarget).toBeGreaterThanOrEqual(44);
    expect(sizing.control).toBeGreaterThanOrEqual(sizing.hitTarget);
  });

  it('takes the gutter from the spacing scale', () => {
    expect(Object.values(spacing)).toContain(sizing.gutter);
  });
});

describe('dynamic type ceilings', () => {
  it('never caps body text, so it can reach 200%', () => {
    for (const level of ['body', 'bodyStrong', 'bodySmall', 'caption'] as const) {
      expect(maxFontScale[level]).toBeUndefined();
    }
  });

  it('caps headings at or above 1.25x, loosening as the level gets smaller', () => {
    const caps = (['display', 'h1', 'h2', 'h3'] as const).map((l) => maxFontScale[l] ?? Infinity);
    expect(caps[0]).toBeGreaterThanOrEqual(1.25);
    expect(caps).toEqual([...caps].sort((a, b) => a - b));
  });

  it('lets small label and button text reach 200%', () => {
    expect(maxFontScale.label).toBeGreaterThanOrEqual(2);
    expect(maxFontScale.button).toBeGreaterThanOrEqual(2);
  });

  it('has a ceiling entry for every type level', () => {
    expect(Object.keys(maxFontScale).sort()).toEqual(Object.keys(typography).sort());
  });
});
