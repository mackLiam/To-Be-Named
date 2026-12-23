import { describe, expect, it } from 'vitest';

import { DEFAULT_TEMPLATE } from './fitPreview';
import {
  AS_DESIGNED,
  canStep,
  coverFor,
  inReach,
  isAsDesigned,
  movedBy,
  parsePlacements,
  sizedBy,
  stepSize,
} from './placement';
import { createPlacementStore } from './placementStore';

describe('placement', () => {
  it('leaves a guard nobody moved exactly as designed', () => {
    const cover = coverFor(AS_DESIGNED);
    expect(cover.bottom).toBeCloseTo(DEFAULT_TEMPLATE.bottom);
    expect(cover.top).toBeCloseTo(DEFAULT_TEMPLATE.top);
    expect([cover.spread, cover.around]).toEqual([1, 0]);
  });

  it('follows the finger: up is up, sideways goes round toward the side dragged to', () => {
    expect(movedBy(AS_DESIGNED, 0, -20, 0.002, 1).up).toBeCloseTo(0.04);
    expect(movedBy(AS_DESIGNED, 10, 0, 0.002, 1).around).toBeGreaterThan(0);
    expect(movedBy(AS_DESIGNED, 10, 0, 0.002, -1).around).toBeLessThan(0);
  });

  it('keeps any guard on the shin, clear of the foot and the knee', () => {
    for (const size of [0.1, 0.6, 1, 9]) {
      for (const up of [-5, 5]) {
        const { bottom, top } = coverFor({ size, up, around: 0 });
        expect(bottom).toBeGreaterThanOrEqual(0.0799);
        expect(top).toBeLessThanOrEqual(0.9501);
      }
    }
    expect(inReach({ size: 1, up: 0, around: 9 }).around).toBeLessThan(0.5);
  });

  it('is sized by a pinch, and not by a broken one', () => {
    expect(sizedBy(AS_DESIGNED, 0.8).size).toBeCloseTo(0.8);
    expect(sizedBy(AS_DESIGNED, Number.NaN)).toBe(AS_DESIGNED);
    expect(sizedBy(AS_DESIGNED, 0)).toBe(AS_DESIGNED);
  });

  it('steps in whole steps until it cannot', () => {
    let p = stepSize({ ...AS_DESIGNED, size: 0.83 }, 1);
    expect(p.size).toBeCloseTo(0.9);
    for (let i = 0; i < 20; i++) p = stepSize(p, -1);
    expect(p.size).toBeCloseTo(0.6);
    expect([canStep(p, -1), canStep(p, 1)]).toEqual([false, true]);
  });

  it('reads back only what makes sense', () => {
    expect(parsePlacements(null)).toEqual({});
    expect(parsePlacements('{')).toEqual({});
    expect(parsePlacements('[1]')).toEqual({});
    const stored = { a: { size: 0.8, up: 0.05, around: 0.1 }, b: { size: 'x' }, c: null };
    expect(parsePlacements(JSON.stringify(stored))).toEqual({ a: stored.a });
    expect(parsePlacements('{"a":{"size":50,"up":0,"around":0}}').a!.size).toBeLessThan(2);
  });
});

describe('placementStore', () => {
  const memory = () => {
    const held = new Map<string, string>();
    return {
      getItem: (k: string) => held.get(k) ?? null,
      setItem: (k: string, v: string) => void held.set(k, v),
      removeItem: (k: string) => void held.delete(k),
    };
  };
  const small = { size: 0.7, up: 0.02, around: 0 };

  it('keeps each guard where it was put, across restarts', async () => {
    const storage = memory();
    await createPlacementStore(storage).place('a', small);
    const again = createPlacementStore(storage);
    await again.ready;
    expect(again.get()).toEqual({ a: small });
    await again.place('a', AS_DESIGNED);
    const third = createPlacementStore(storage);
    await third.ready;
    expect(third.get()).toEqual({});
    expect(isAsDesigned(AS_DESIGNED)).toBe(true);
  });

  it('still works when nothing can be stored', async () => {
    const store = createPlacementStore(undefined);
    await store.place('a', small);
    expect(store.get().a).toEqual(small);
  });
});
