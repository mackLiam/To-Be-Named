import { validateColorOptions, type ColorPart } from '@forms/shared/colors';
import { describe, expect, it } from 'vitest';

import { fromDraft, moveRow, pickerHex, toDraft } from './color-editor';

const PARTS: ColorPart[] = [
  { id: 'shell', name: 'Shell', colors: [{ id: 'black', name: 'Black', hex: '#111111' }] },
];

describe('color editor drafts', () => {
  it('round-trips saved parts unchanged', () => {
    expect(fromDraft(toDraft(PARTS))).toEqual(PARTS);
  });

  it('keeps the id when a part or color is renamed', () => {
    const draft = toDraft(PARTS);
    draft[0]!.name = 'Outer shell';
    draft[0]!.colors[0]!.name = 'Jet';
    expect(fromDraft(draft)).toEqual([
      { id: 'shell', name: 'Outer shell', colors: [{ id: 'black', name: 'Jet', hex: '#111111' }] },
    ]);
  });

  it('gives new rows ids that never clash, and trims what was typed', () => {
    const draft = toDraft(PARTS);
    draft[0]!.colors[0]!.name = 'Jet';
    draft[0]!.colors.push({ key: 'n1', id: '', name: ' Black ', hex: ' #ABCDEF ' });
    draft.push({
      key: 'n2',
      id: '',
      name: 'Shell',
      colors: [{ key: 'n3', id: '', name: 'Red', hex: '#ff0000' }],
    });
    const parts = fromDraft(draft);
    expect(parts[0]!.colors[1]).toEqual({ id: 'black-2', name: 'Black', hex: '#abcdef' });
    expect(parts[1]!.id).toBe('shell-2');
    expect(validateColorOptions(parts)).toEqual([]);
  });

  it('leaves an unnamed row for validation to refuse', () => {
    const draft = toDraft(PARTS);
    draft[0]!.colors.push({ key: 'n1', id: '', name: '', hex: '#000000' });
    expect(validateColorOptions(fromDraft(draft)).length).toBeGreaterThan(0);
  });
});

describe('moveRow', () => {
  it('swaps neighbours and stops at both ends', () => {
    expect(moveRow(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moveRow(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c']);
    expect(moveRow(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'b', 'c']);
  });
});

describe('pickerHex', () => {
  it('accepts only a complete value', () => {
    expect(pickerHex(' #B0362C ')).toBe('#b0362c');
    expect(pickerHex('#b03')).toBeNull();
    expect(pickerHex('red')).toBeNull();
  });
});
