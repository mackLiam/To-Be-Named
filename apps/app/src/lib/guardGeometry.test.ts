import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Measurements } from '@forms/shared';

import { readGuardDesign } from '@forms/shared/guardDesign';

import { DEFAULT_TEMPLATE } from './fitPreview';
import {
  customerLeg,
  dressLeg,
  guardMiddle,
  legFromMeasurements,
  legFromModel,
  plainLeg,
  ringsFromMeasurements,
  type GuardPart,
} from './guardGeometry';
import { SLICE_DIMS, SLICES, sliceKey } from './library';

const values = { Leg_Length: 390 } as Measurements;
SLICES.forEach((slice, i) => {
  for (const dim of SLICE_DIMS) values[sliceKey(slice, dim)] = 68 + i * 12;
});
const cover = DEFAULT_TEMPLATE;

function range(mesh: Pick<GuardPart, 'positions'>, axis: number): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = axis; i < mesh.positions.length; i += 3) {
    lo = Math.min(lo, mesh.positions[i]!);
    hi = Math.max(hi, mesh.positions[i]!);
  }
  return [lo, hi];
}

/** Six times the enclosed volume; positive only when faces point outward. */
function signedVolume({ positions: p }: Pick<GuardPart, 'positions'>): number {
  let sum = 0;
  for (let i = 0; i < p.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = p.subarray(i, i + 9) as unknown as number[];
    sum +=
      ax! * (by! * cz! - bz! * cy!) + ay! * (bz! * cx! - bx! * cz!) + az! * (bx! * cy! - by! * cx!);
  }
  return sum;
}

const shared = join(__dirname, '../../../../packages/shared');
const json = (path: string) => JSON.parse(readFileSync(join(shared, path), 'utf8')) as unknown;
const DESIGNS = ['mvp-1', 'vented', 'zoned', 'shell-and-liner', 'shield'];
const design = (name: string) => readGuardDesign(json(`guard-designs/${name}.json`))!;

describe('dressLeg', () => {
  const left = legFromMeasurements(values, 'L')!;
  const right = legFromMeasurements(values, 'R')!;

  it.each(DESIGNS)('wraps the real %s guard on both legs, right side out', (name) => {
    for (const leg of [left, right]) {
      for (const part of dressLeg(leg, design(name))) {
        expect([...part.positions, ...part.normals].every(Number.isFinite)).toBe(true);
        expect(signedVolume(part)).toBeGreaterThan(0);
      }
    }
  });

  it('spans the covered part of the leg', () => {
    const [shell] = dressLeg(right, design('mvp-1'));
    expect(range(shell!, 2)[0]).toBeCloseTo(cover.bottom * 390, 1);
    expect(range(shell!, 2)[1]).toBeCloseTo(cover.top * 390, 1);
    const [low] = dressLeg(right, design('mvp-1'), { ...cover, bottom: 0.3, top: 0.6 });
    expect(range(low!, 2)[0]).toBeCloseTo(0.3 * 390, 1);
    expect(range(low!, 2)[1]).toBeCloseTo(0.6 * 390, 1);
  });

  it.each(DESIGNS)('keeps %s outside the skin and in front of the leg', (name) => {
    const ys = right.rings.flatMap((r) => r.points.map(([, y]) => y));
    for (const part of dressLeg(right, design(name))) {
      const p = part.positions;
      expect(range(part, 1)[0]).toBeGreaterThan(Math.min(...ys) + 20);
      for (let i = 0; i < p.length; i += 3) {
        const ring = right.rings.reduce((best, r) =>
          Math.abs(r.z - p[i + 2]!) < Math.abs(best.z - p[i + 2]!) ? r : best,
        );
        const [cx, cy] = ring.center;
        const aim = Math.atan2(p[i + 1]! - cy, p[i]! - cx);
        const under = ring.points.reduce((best, q) => {
          const off = ([x, y]: [number, number]) => 1 - Math.cos(Math.atan2(y - cy, x - cx) - aim);
          return off(q) < off(best) ? q : best;
        });
        expect(Math.hypot(p[i]! - cx, p[i + 1]! - cy)).toBeGreaterThan(
          Math.hypot(under[0] - cx, under[1] - cy) - 1,
        );
      }
    }
  });

  it('shades what sits deeper darker', () => {
    const [body] = dressLeg(right, design('zoned'));
    const shade = [...body!.shade];
    expect(shade).toHaveLength(body!.positions.length);
    expect(Math.max(...shade.slice(0, 30000))).toBeLessThanOrEqual(1);
    expect(new Set(shade.map((s) => s.toFixed(1))).size).toBeGreaterThan(3);
  });

  it('reaches further round the outside, mirrored between the legs', () => {
    const r = range(dressLeg(right, design('mvp-1'))[0]!, 0);
    const l = range(dressLeg(left, design('mvp-1'))[0]!, 0);
    expect(r[1]).toBeGreaterThan(-r[0]);
    expect(l[0]).toBeCloseTo(-r[1], 1);
    expect(l[1]).toBeCloseTo(-r[0], 1);
  });

  it('rejects a band outside the leg', () => {
    for (const [bottom, top] of [
      [0.5, 0.5],
      [-0.1, 0.5],
      [0.2, 1.1],
      [Number.NaN, 0.5],
    ] as const) {
      expect(() => dressLeg(right, [], { ...cover, bottom, top })).toThrow(RangeError);
    }
  });
});

describe('legFromMeasurements', () => {
  it('draws nothing for missing or unusable measurements', () => {
    expect(legFromMeasurements(undefined, 'R')).toBeNull();
    expect(legFromMeasurements({ Leg_Length: 390 }, 'R')).toBeNull();
    expect(legFromMeasurements({ ...values, S2_OW: Number.NaN }, 'R')).toBeNull();
  });

  it('keeps the measured width and depth while shaping the outline', () => {
    for (const side of ['L', 'R'] as const) {
      const at = ringsFromMeasurements(values, side)[16]!; // 0.4 of the way up: S2
      const xs = at.points.map(([x]) => x);
      const ys = at.points.map(([, y]) => y);
      expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(values.S2_OD, 1);
      expect(Math.abs(Math.max(...xs) - Math.min(...xs) - values.S2_OW)).toBeLessThan(1);
    }
  });
});

describe('legFromModel', () => {
  const model = json('tests/fixtures/leg-model-v1/valid-python-output.json') as Record<
    string,
    unknown
  >;

  it('takes a scanned leg model, and a guard fits it', () => {
    const leg = legFromModel(model)!;
    expect(leg.legLengthMm).toBeCloseTo(model.leg_length_mm as number, 3);
    expect(signedVolume(dressLeg(leg, design('mvp-1'))[0]!)).toBeGreaterThan(0);
  });

  it('is what a customer sees, unless it is missing, broken or the other leg', () => {
    const { side } = legFromModel(model)!;
    const other = side === 'L' ? 'R' : 'L';
    const length = model.leg_length_mm as number;
    expect(customerLeg(model, values, side)!.legLengthMm).toBeCloseTo(length, 3);
    for (const [bad, leg] of [
      [undefined, side],
      [{ ...model, rings: [] }, side],
      [model, other],
    ] as const) {
      const drawn = customerLeg(bad, values, leg)!;
      expect(drawn.side).toBe(leg);
      expect(drawn.legLengthMm).toBeCloseTo(values.Leg_Length, 3);
    }
    expect(customerLeg(undefined, undefined, side)).toBeNull();
  });

  it('draws nothing for an invalid model', () => {
    expect(legFromModel({ ...model, rings: [] })).toBeNull();
  });
});

describe('plainLeg', () => {
  it('is a whole leg on either side', () => {
    expect(plainLeg('L').side).toBe('L');
    expect(plainLeg().leg.positions.every(Number.isFinite)).toBe(true);
  });
});

it('turns a guard about its own middle', () => {
  const leg = plainLeg();
  const middle = guardMiddle(leg);
  const [body] = dressLeg(leg, design('mvp-1'));
  middle.forEach((at, axis) => {
    const [lo, hi] = range(body!, axis);
    expect(Math.abs(at - (lo + hi) / 2)).toBeLessThan(15);
  });
});
