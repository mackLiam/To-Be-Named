import type { ColorPart } from '@forms/shared/colors';
import { describe, expect, it } from 'vitest';

import { contrastRatio } from '../theme/contrast';
import { colors } from '../theme/tokens';
import {
  checkColor,
  guardPaint,
  needsOutline,
  partPaint,
  pickableParts,
  twoTone,
} from './guardColors';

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

describe('guardPaint', () => {
  it('starts on the first color and follows the picks', () => {
    expect(guardPaint(PARTS)).toEqual({ shell: '#ffffff', liner: '#2255cc' });
    expect(guardPaint(PARTS, { shell: 'gone' }).shell).toBe('#ffffff');
  });

  it('paints any part a design adds, and stands in for ones with no color', () => {
    expect(guardPaint([{ ...PARTS[0]!, id: 'base' }])).toEqual({ base: '#ffffff' });
    expect(partPaint({}, 'shell', 0)).toBe(colors.yellow);
    expect(partPaint({}, 'strap', 5)).toBe(colors.brick[500]);
    expect(partPaint({ strap: '#ffffff' }, 'strap', 5)).toBe('#ffffff');
  });

  it('keeps a black shell visible on the dark stage', () => {
    expect(guardPaint(PARTS, { shell: 'black' }).shell).not.toBe('#000000');
  });

  it('draws a one-part guard in one color on the flat drawings', () => {
    expect(twoTone({ shell: '#ffffff' })).toEqual({ face: '#ffffff', edge: '#ffffff' });
    expect(twoTone(guardPaint(PARTS))).toEqual({ face: '#ffffff', edge: '#2255cc' });
    expect(twoTone({})).toEqual({ face: colors.yellow, edge: colors.brick[500] });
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
