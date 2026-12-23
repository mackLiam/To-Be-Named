import { describe, expect, it } from 'vitest';

import { guessParts, partChoices } from './guard-design-form';

const color = { id: 'red', name: 'Red', hex: '#b0362c' };

describe('partChoices', () => {
  it('uses the parts that have colors, else shell and liner', () => {
    expect(partChoices([{ id: 'body', name: 'Guard', colors: [color] }])).toEqual([
      { id: 'body', name: 'Guard' },
    ]);
    expect(partChoices([]).map(({ id }) => id)).toEqual(['shell', 'liner']);
  });
});

describe('guessParts', () => {
  const choices = partChoices([]);
  it('reads the part from the file name, in any order', () => {
    expect(guessParts(['MVP Liner.stl', 'MVP Shell.stl'], choices)).toEqual(['liner', 'shell']);
  });

  it('gives an unclear name what is left, and never one part twice', () => {
    expect(guessParts(['Part 1.stl', 'shell.stl'], choices)).toEqual(['liner', 'shell']);
    expect(guessParts(['shell a.stl', 'shell b.stl'], choices)).toEqual(['shell', 'liner']);
  });

  it('refuses more files than parts', () => {
    expect(guessParts(['a', 'b', 'c'], choices)).toBeNull();
  });
});
