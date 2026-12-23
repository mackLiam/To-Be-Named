import { describe, expect, it } from 'vitest';

import {
  colorId,
  colorsLabel,
  MAX_COLOR_PARTS,
  MAX_COLORS_PER_PART,
  orderColors,
  resolvePicks,
  toColorOptions,
  validateColorOptions,
  type ColorPart,
} from '../src/colors.js';

const PARTS: ColorPart[] = [
  {
    id: 'shell',
    name: 'Shell',
    colors: [
      { id: 'black', name: 'Black', hex: '#111111' },
      { id: 'white', name: 'White', hex: '#ffffff' },
    ],
  },
  { id: 'liner', name: 'Liner', colors: [{ id: 'red', name: 'Red', hex: '#b0362c' }] },
];

const part = (patch: object) => [{ ...PARTS[0], ...patch }];
const color = (patch: object) => part({ colors: [{ ...PARTS[0]!.colors[0], ...patch }] });

describe('validateColorOptions', () => {
  it('accepts parts with colors, and no parts at all', () => {
    expect(validateColorOptions(PARTS)).toEqual([]);
    expect(validateColorOptions([])).toEqual([]);
  });

  it.each([
    ['not a list', { shell: [] }],
    ['null', null],
    ['a part that is not an object', ['shell']],
    ['a part with no colors', part({ colors: [] })],
    ['a part with no name', part({ name: ' ' })],
    ['a part with a bad id', part({ id: 'Outer Shell' })],
    ['a repeated part', [PARTS[0], PARTS[0]]],
    ['a repeated color', part({ colors: [PARTS[0]!.colors[0], PARTS[0]!.colors[0]] })],
    [
      'two colors with one name',
      part({ colors: [PARTS[0]!.colors[0], { id: 'black-2', name: 'black', hex: '#000000' }] }),
    ],
    ['a color that is not an object', part({ colors: ['black'] })],
    ['a color with no name', color({ name: '' })],
    ['a color with a long name', color({ name: 'x'.repeat(31) })],
    ['a short hex', color({ hex: '#111' })],
    ['an upper case hex', color({ hex: '#ABCDEF' })],
    ['a css injection as hex', color({ hex: 'red;background:url(x)' })],
    [
      'too many parts',
      Array.from({ length: MAX_COLOR_PARTS + 1 }, (_, i) => ({ ...PARTS[0], id: `p${i}` })),
    ],
    [
      'too many colors',
      part({
        colors: Array.from({ length: MAX_COLORS_PER_PART + 1 }, (_, i) => ({
          id: `c${i}`,
          name: `C${i}`,
          hex: '#111111',
        })),
      }),
    ],
  ])('rejects %s', (_label, value) => {
    expect(validateColorOptions(value).length).toBeGreaterThan(0);
    expect(toColorOptions(value)).toEqual([]);
  });
});

describe('resolvePicks', () => {
  it('starts on the first color of every part', () => {
    expect(resolvePicks(PARTS)).toEqual({ shell: 'black', liner: 'red' });
  });

  it('keeps an offered pick and replaces a withdrawn one', () => {
    expect(resolvePicks(PARTS, { shell: 'white', liner: 'gone' })).toEqual({
      shell: 'white',
      liner: 'red',
    });
  });

  it('is empty for a product with no colors', () => {
    expect(resolvePicks([], { shell: 'white' })).toEqual({});
  });
});

describe('orderColors', () => {
  it('snapshots names and values, not just ids', () => {
    expect(orderColors(PARTS, { shell: 'white', liner: 'red' })).toEqual([
      { part: 'shell', part_name: 'Shell', color: 'white', color_name: 'White', hex: '#ffffff' },
      { part: 'liner', part_name: 'Liner', color: 'red', color_name: 'Red', hex: '#b0362c' },
    ]);
    expect(orderColors([], {})).toEqual([]);
  });

  it.each([
    ['a missing part', { shell: 'white' }],
    ['a withdrawn color', { shell: 'gold', liner: 'red' }],
    ['an extra part', { shell: 'white', liner: 'red', strap: 'red' }],
    ['another part instead', { shell: 'white', strap: 'red' }],
    ['an inherited key', { shell: 'white', toString: 'red' }],
  ])('refuses %s', (_label, picks) => {
    expect(orderColors(PARTS, picks)).toBeNull();
  });
});

describe('labels', () => {
  it('writes one line for people', () => {
    expect(colorsLabel(orderColors(PARTS, { shell: 'black', liner: 'red' }))).toBe(
      'Shell: Black, Liner: Red',
    );
    expect(colorsLabel(null)).toBe('');
  });

  it('makes ids from names', () => {
    expect(colorId('Bright Red')).toBe('bright-red');
    expect(colorId('  50/50 Grey! ')).toBe('50-50-grey');
    expect(colorId('!!!')).toBe('');
  });
});
