import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Measurements } from '@forms/shared';
import type { LegModel } from '@forms/shared/legModel';
import type { Placement } from '@forms/shared/placement';

import { ringsOf } from './legGeometry';
import { readGuardDesign } from '@forms/shared/guardDesign';

import { DEFAULT_TEMPLATE } from './fitPreview';
import {
  customerLeg,
  bendable,
  modelValues,
  dressLeg,
  standing,
  wearGuard,
  guardMiddle,
  legFromMeasurements,
  legFromModel,
  plainLeg,
  ringsFromMeasurements,
  type GuardPart,
} from './guardGeometry';
import { SLICE_DIMS, SLICES, sliceKey } from './library';
import { AS_DESIGNED, coverFor } from './placement';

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

  it('moves a worn guard to just where it would be built', () => {
    const to = { bottom: 0.3, top: 0.7, wrap: cover.wrap, spread: 0.7, around: 0.2 };
    const guard = wearGuard(left, design('mvp-1'));
    guard.move(to);
    guard.settle();
    const built = dressLeg(left, design('mvp-1'), to)[0]!;
    expect(guard.parts[0]!.positions).toEqual(built.positions);
    // Bent less when smaller, a few corners are shaded as they were before the move.
    const off = built.normals.filter((n, i) => Math.abs(n - guard.parts[0]!.normals[i]!) > 0.3);
    expect(off.length / built.normals.length).toBeLessThan(0.02);
  });

  it('narrows, and turns toward the outside of either leg', () => {
    const across = (leg: typeof left, more: object) =>
      range(dressLeg(leg, design('mvp-1'), { ...cover, ...more })[0]!, 0);
    const [from, to] = across(right, {});
    const small = across(right, { spread: 0.6 });
    expect(small[1]! - small[0]!).toBeLessThan((to! - from!) * 0.85);
    const middle = ([lo, hi]: number[]) => (lo! + hi!) / 2;
    const turned = [right, left].map(
      (leg) =>
        middle(across(leg, { spread: 0.6, around: 0.3 })) - middle(across(leg, { spread: 0.6 })),
    );
    expect(turned[0]).toBeGreaterThan(5);
    expect(turned[1]).toBeCloseTo(-turned[0]!, 1);
  });

  it.each(DESIGNS)('stays off the skin with %s anywhere, at any size', (name) => {
    const drawn = right.rings.map(({ z, center: [cx, cy], points }) => ({
      z,
      out: (x: number, y: number) => {
        const aim = Math.atan2(y - cy, x - cx);
        const off = (p: readonly number[]) => Math.cos(Math.atan2(p[1]! - cy, p[0]! - cx) - aim);
        const under = points.reduce((best, p) => (off(p) > off(best) ? p : best));
        return Math.hypot(x - cx, y - cy) - Math.hypot(under[0] - cx, under[1] - cy);
      },
    }));
    const guard = wearGuard(right, design(name));
    for (const size of [0.6, 1.15]) {
      for (const [up, around] of [
        [-1, 0.35],
        [1, -0.35],
      ] as const) {
        guard.move(coverFor({ size, up, around }));
        for (const { positions: p } of guard.parts) {
          for (let i = 0; i < p.length; i += 9 * 7) {
            const mid = (k: number) => (p[i + k]! + p[i + k + 3]! + p[i + k + 6]!) / 3;
            const ring = drawn.reduce((best, r) =>
              Math.abs(r.z - mid(2)) < Math.abs(best.z - mid(2)) ? r : best,
            );
            // Nearest ring and point, not the exact skin: a coarse look for guards gone astray.
            expect(ring.out(mid(0), mid(1))).toBeGreaterThan(-4);
            expect(ring.out(mid(0), mid(1))).toBeLessThan(18);
          }
        }
      }
    }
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
    expect(Math.abs(at - (lo + hi) / 2)).toBeLessThan(20);
  });
});

describe('standing', () => {
  const back = [0, 100, 200, 300, 400].map((z) => ({
    z,
    center: [0, 30 - z / 10] as [number, number],
    points: [
      [40, 30 - z / 10],
      [0, 70 - z / 10],
      [-40, 30 - z / 10],
      [0, -10 - z / 10],
    ] as [number, number][],
  }));

  it('puts the knee over the ankle, changing no height and no section', () => {
    const up = standing(back);
    up.forEach((ring, k) => {
      expect(ring.z).toBe(back[k]!.z);
      expect(ring.center[1]).toBeCloseTo(30);
      expect(ring.points[1]![1] - ring.points[3]![1]).toBeCloseTo(80);
    });
    expect(standing(up)[4]!.center[1]).toBeCloseTo(30);
  });
});

describe('bendable', () => {
  it.each(DESIGNS)('cuts up the long faces of %s and leaves no gap', (name) => {
    for (const part of design(name)) {
      const { uvh, indices } = bendable(part);
      for (let f = 0; f < indices.length; f += 3) {
        for (let k = 0; k < 3; k++) {
          const [a, b] = [indices[f + k]!, indices[f + ((k + 1) % 3)]!];
          expect(Math.abs(uvh[a * 3 + 1]! - uvh[b * 3 + 1]!)).toBeLessThan(0.035);
        }
      }
      const open = (indices: Uint16Array) => {
        const all = new Set<string>();
        for (let f = 0; f < indices.length; f += 3) {
          for (let k = 0; k < 3; k++) all.add(`${indices[f + k]} ${indices[f + ((k + 1) % 3)]}`);
        }
        return [...all].filter((side) => !all.has(side.split(' ').reverse().join(' '))).length;
      };
      expect(open(indices)).toBe(open(part.indices));
    }
  });
});

describe('the inside of a guard', () => {
  // A bare surface lying on the inside, so its corners are the inside itself. Fine enough
  // that bendable() leaves it as it is.
  const [rows, columns] = [48, 30];
  const sheet = {
    id: 'sheet',
    name: 'Sheet',
    uvh: new Float32Array(
      Array.from({ length: (rows + 1) * (columns + 1) }, (_, i) => [
        (2 * (i % (columns + 1))) / columns - 1,
        Math.floor(i / (columns + 1)) / rows,
        0,
      ]).flat(),
    ),
    indices: new Uint16Array(
      Array.from({ length: rows * columns }, (_, i) => {
        const a = i + Math.floor(i / columns);
        return [a, a + 1, a + columns + 2, a, a + columns + 2, a + columns + 1];
      }).flat(),
    ),
  };
  /** Of the front line, by row. */
  const front = (p: Float32Array, row: number) => {
    const last = row === rows;
    const at = ((last ? row - 1 : row) * columns + columns / 2) * 18 + (last ? 15 : 0);
    return [p[at]!, p[at + 1]!, p[at + 2]!] as const;
  };
  const leg = legFromMeasurements(values, 'L')!;
  const places = [
    AS_DESIGNED,
    { size: 0.6, up: -0.2, around: 0.35 },
    { size: 1.15, up: 0.1, around: -0.35 },
  ];

  it.each(places)('is stiff: its front is a straight line at %o', (place) => {
    const p = dressLeg(leg, [sheet], coverFor(place))[0]!.positions;
    const [lo, mid, hi] = [front(p, 0), front(p, rows / 2), front(p, rows)];
    for (const axis of [0, 1, 2] as const) {
      // Lifted off the leg a little, not quite the same way all along.
      expect(Math.abs((lo[axis] + hi[axis]) / 2 - mid[axis])).toBeLessThan(0.6);
    }
  });

  it.each(places)('lies close to the leg and not in it at %o', (place) => {
    const p = dressLeg(leg, [sheet], coverFor(place))[0]!.positions;
    let sum = 0;
    for (let i = 0; i < p.length; i += 3) {
      const k = leg.rings.findIndex((r) => r.z >= p[i + 2]! - 1e-3);
      const { center, points } = leg.rings[k]!;
      const [x, y] = [p[i]! - center[0], p[i + 1]! - center[1]];
      const off = (q: readonly number[]) =>
        Math.abs(
          Math.sin((Math.atan2(q[1]! - center[1], q[0]! - center[0]) - Math.atan2(y, x)) / 2),
        );
      const under = points.reduce((best, q) => (off(q) < off(best) ? q : best));
      const gap = Math.hypot(x, y) - Math.hypot(under[0] - center[0], under[1] - center[1]);
      expect(gap).toBeGreaterThan(-2.5); // nearest ring and point only
      sum += gap;
    }
    expect(sum / (p.length / 3)).toBeLessThan(7);
  });
});

describe('modelValues', () => {
  interface Case {
    leg_model: string;
    wrap: { inner: number; outer: number };
    placement: Placement | null;
    values: Measurements;
  }
  const { cases } = json('tests/fixtures/guard-values-v1.json') as { cases: Case[] };

  // Worked out by the pipeline (services/pipeline/tests/test_contour.py).
  it.each(cases.map((c, i) => [i, c] as const))(
    'orders the guard that is on screen, case %i',
    (_i, { leg_model: name, wrap, placement, values: ordered }) => {
      const leg = legFromModel(json(`tests/fixtures/leg-model-v1/${name}.json`))!;
      const shown = modelValues(leg, { ...coverFor(placement ?? AS_DESIGNED), wrap });
      expect(Object.keys(shown).sort()).toEqual(Object.keys(ordered).sort());
      for (const [key, value] of Object.entries(ordered)) {
        expect(Math.abs(shown[key as keyof Measurements] - value), key).toBeLessThan(0.1);
      }
    },
  );
});

describe('a printed guard', () => {
  interface Case {
    design: string;
    leg_model: string;
    wrap: { inner: number; outer: number };
    placement: Placement | null;
    points: [number, number, number][];
  }
  const { cases } = json('tests/fixtures/wrapped-guard-v1.json') as { cases: Case[] };

  // Points of the file to print, from the pipeline (services/pipeline/tests/test_wrap.py).
  it.each(cases.map((c, i) => [i, c] as const))('is the one on screen, case %i', (_i, c) => {
    const model = json(`tests/fixtures/leg-model-v1/${c.leg_model}.json`) as LegModel;
    // The leg as scanned: standing() only slides it upright for looks.
    const leg = { rings: ringsOf(model), side: model.leg };
    const cover = { ...coverFor(c.placement ?? AS_DESIGNED), wrap: c.wrap };
    const { positions } = dressLeg(leg, design(c.design), cover)[0]!;
    for (const [x, y, z] of c.points) {
      let nearest = Infinity;
      for (let i = 0; i < positions.length; i += 3) {
        const d = Math.hypot(positions[i]! - x, positions[i + 1]! - y, positions[i + 2]! - z);
        nearest = Math.min(nearest, d);
      }
      expect(nearest).toBeLessThan(0.1);
    }
  });
});
