import type { Measurements } from '@forms/shared';
import { describe, expect, it } from 'vitest';

import { ringsFromMeasurements } from './guardGeometry';
import { wholeLeg } from './legShape';
import { SLICE_DIMS, SLICES, sliceKey } from './library';

const values = { Leg_Length: 390 } as Measurements;
SLICES.forEach((slice, i) => {
  for (const dim of SLICE_DIMS) values[sliceKey(slice, dim)] = 68 + i * 12;
});

function points(mesh: { positions: Float32Array }): [number, number, number][] {
  return Array.from({ length: mesh.positions.length / 3 }, (_, i) => [
    mesh.positions[i * 3]!,
    mesh.positions[i * 3 + 1]!,
    mesh.positions[i * 3 + 2]!,
  ]);
}

describe.each(['L', 'R'] as const)('wholeLeg %s', (side) => {
  const rings = ringsFromMeasurements(values, side);
  const leg = wholeLeg(rings, side);
  const all = points(leg);

  it('is finite, with an opacity for every vertex', () => {
    expect([...leg.positions, ...leg.normals, ...leg.alpha].every(Number.isFinite)).toBe(true);
    expect(leg.alpha).toHaveLength(all.length);
    expect(Math.min(...leg.alpha)).toBe(0);
  });

  it('stands on a foot that points forward', () => {
    const ankleFront = Math.max(...rings[0]!.points.map(([, y]) => y));
    const toe = all.reduce((a, b) => (b[1] > a[1] ? b : a));
    expect(leg.soleMm).toBeLessThan(-50);
    expect(toe[1]).toBeGreaterThan(ankleFront + 100);
    expect(toe[2]).toBeLessThan(-30);
  });

  it('runs from the shin into the foot without a corner', () => {
    const ankle = rings[0]!;
    const front = Math.max(...ankle.points.map(([, y]) => y));
    const near = all.filter(([, , z]) => z < ankle.z && z > ankle.z - 12);
    const reach = Math.max(...near.map(([, y]) => y));
    expect(Math.abs(reach - front)).toBeLessThan(6);
  });

  it('wears a cleat that stands on its studs and covers the foot', () => {
    const trim = points(leg.cleat.trim);
    const upper = points(leg.cleat.upper);
    expect(Math.min(...trim.map(([, , z]) => z))).toBeCloseTo(leg.soleMm, 3);
    expect([...leg.cleat.trim.normals, ...leg.cleat.upper.normals].every(Number.isFinite)).toBe(
      true,
    );
    const toe = (mesh: [number, number, number][]) => Math.max(...mesh.map(([, y]) => y));
    expect(toe(upper)).toBeGreaterThan(toe(all));
    // Below any guard, which starts a fifth of the way up.
    expect(Math.max(...upper.map(([, , z]) => z))).toBeLessThan(0);
    for (const mesh of [leg.cleat.trim, leg.cleat.upper]) {
      expect(Math.max(...mesh.indices)).toBeLessThan(mesh.positions.length / 3);
    }
  });

  it('shades within bounds, one grey per vertex', () => {
    expect(leg.shade).toHaveLength(all.length);
    expect(Math.min(...leg.shade)).toBeGreaterThanOrEqual(0.7);
    expect(Math.max(...leg.shade)).toBeLessThanOrEqual(1.13);
  });

  it('keeps the measured part solid and exactly as given', () => {
    const drawn = all.filter((_, i) => leg.alpha[i] === 1);
    for (const ring of [rings[0]!, rings[20]!, rings[rings.length - 1]!]) {
      const [x, y] = ring.points[7]!;
      expect(drawn.some(([a, b, z]) => Math.hypot(a - x, b - y, z - ring.z) < 0.001)).toBe(true);
    }
  });
});

it('mirrors the big toe', () => {
  const toeX = (side: 'L' | 'R') =>
    points(wholeLeg(ringsFromMeasurements(values, side), side)).reduce((a, b) =>
      b[1] > a[1] ? b : a,
    )[0];
  expect(toeX('L')).toBeGreaterThan(5);
  expect(toeX('R')).toBeCloseTo(-toeX('L'), 3);
});
