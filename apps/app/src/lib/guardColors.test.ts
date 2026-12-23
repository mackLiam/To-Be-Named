import type { ColorPart } from '@forms/shared/colors';
import { describe, expect, it } from 'vitest';

import { contrastRatio } from '../theme/contrast';
import { colors } from '../theme/tokens';
import { checkColor, guardColors, needsOutline, PHOTO_COLORS, pickableParts } from './guardColors';

const PARTS: ColorPart[] = [
  {
    id: 'shell',
    name: 'Shell',
    colors: [
      { id: 'white', name: 'White', hex: '#ffffff' },
      { id: 'black', name: 'Black', hex: '#000000' },
    ],
  },
  { id: 'liner', name: 'Liner', colors: [{ id: 'blue', name: 'Blue', hex: '#2255cc' }] },
];

describe('guardColors', () => {
  it('matches the photo until a product has colors', () => {
    expect(guardColors([])).toEqual(PHOTO_COLORS);
  });

  it('starts on the first color and follows the picks', () => {
    expect(guardColors(PARTS)).toEqual({ shell: '#ffffff', liner: '#2255cc' });
    expect(guardColors(PARTS, { shell: 'gone' }).shell).toBe('#ffffff');
  });

  it('ignores parts it cannot draw', () => {
    expect(guardColors([{ ...PARTS[0]!, id: 'strap' }])).toEqual(PHOTO_COLORS);
  });

  it('keeps a black shell visible on the dark stage', () => {
    const { shell } = guardColors(PARTS, { shell: 'black' });
    expect(shell).toBe(colors.neutral[900]);
  });
});

describe('swatches', () => {
  it('outlines only colors that fade into the page', () => {
    expect(needsOutline('#ffffff')).toBe(true);
    expect(needsOutline(colors.yellow)).toBe(true);
    expect(needsOutline('#000000')).toBe(false);
    expect(needsOutline(colors.brick[500])).toBe(false);
  });

  it.each(['#ffffff', '#000000', '#808080', '#b0362c', '#edd27a', '#2255cc'])(
    'draws a readable check on %s',
    (hex) => {
      expect(contrastRatio(checkColor(hex), hex)).toBeGreaterThanOrEqual(3);
    },
  );

  it('offers only parts with a choice', () => {
    expect(pickableParts(PARTS).map((part) => part.id)).toEqual(['shell']);
  });
});
