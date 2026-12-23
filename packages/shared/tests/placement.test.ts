import { describe, expect, it } from 'vitest';

import { AS_DESIGNED, inReach, orderPlacement, placementLabel } from '../src/placement.js';

describe('orderPlacement', () => {
  it('stores nothing for a guard nobody moved', () => {
    expect([undefined, null, AS_DESIGNED].map(orderPlacement)).toEqual([null, null, null]);
  });

  it('takes anything the app lets a customer do, rounded', () => {
    for (const size of [0.6, 0.83333333, 1.15]) {
      for (const up of [-1, 0.0123456, 1]) {
        for (const around of [-1, 0.2, 1]) {
          const placed = inReach({ size, up, around });
          const stored = orderPlacement(placed)!;
          expect(stored.size).toBeCloseTo(placed.size, 3);
          expect(stored.up).toBeCloseTo(placed.up, 3);
          expect(stored.around).toBeCloseTo(placed.around, 3);
          // And what is stored can be ordered again.
          expect(orderPlacement(stored)).toEqual(stored);
        }
      }
    }
  });

  it.each([
    ['too small', { size: 0.5, up: 0, around: 0 }],
    ['too big', { size: 1.2, up: 0, around: 0 }],
    ['over the knee', { size: 1, up: 0.2, around: 0 }],
    ['over the foot', { size: 1, up: -0.2, around: 0 }],
    ['round the calf', { size: 1, up: 0, around: 0.5 }],
    ['missing a part', { size: 0.8, up: 0 }],
    ['not numbers', { size: '0.8', up: 0, around: 0 }],
    ['infinite', { size: 0.8, up: Infinity, around: 0 }],
    ['a list', [1, 0, 0]],
  ])('refuses one that is %s', (_label, value) => {
    expect(orderPlacement(value)).toBeUndefined();
  });
});

describe('placementLabel', () => {
  it('says what moved', () => {
    expect(placementLabel(null)).toBe('');
    expect(placementLabel({ size: 0.85, up: -0.03, around: 0.1 })).toBe(
      '85% size, 3% of leg length lower, 6 degrees toward the outside',
    );
  });
});
