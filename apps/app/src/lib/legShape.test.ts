import type { Measurements } from '@forms/shared';
import { describe, expect, it } from 'vitest';

import { CLEAT_PARTS, type CleatPart } from './cleat';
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
    const toe = points(leg.cleat.upper).reduce((a, b) => (b[1] > a[1] ? b : a));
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

  it('wears a whole cleat that stands on its studs, below any guard', () => {
    for (const part of CLEAT_PARTS) {
      const mesh = leg.cleat[part];
      expect(mesh.indices.length).toBeGreaterThan(0);
      expect([...mesh.positions, ...mesh.normals].every(Number.isFinite)).toBe(true);
      expect(Math.max(...mesh.indices)).toBeLessThan(mesh.positions.length / 3);
    }
    const heights = (part: CleatPart) => points(leg.cleat[part]).map(([, , z]) => z);
    expect(Math.abs(Math.min(...heights('studs')) - leg.soleMm)).toBeLessThan(0.5);
    // A guard starts a fifth of the way up.
    expect(Math.max(...heights('tongue'))).toBeLessThan(0.2 * 390);
  });

  it('fits the ankle with no gap behind the heel or the tongue', () => {
    const xs = rings[0]!.points.map(([x]) => x);
    const mid = (Math.min(...xs) + Math.max(...xs)) / 2;
    const along = (list: [number, number, number][], z: number) =>
      list.filter((p) => Math.abs(p[0] - mid) < 12 && Math.abs(p[2] - z) < 6).map(([, y]) => y);
    const skin = along(all, 4);
    const tongue = Math.min(...along(points(leg.cleat.tongue), 4)) - Math.max(...skin);
    const heel =
      Math.min(...skin) - Math.max(...along(points(leg.cleat.upper), 4).filter((y) => y < 0));
    for (const gap of [tongue, heel]) {
      expect(gap).toBeGreaterThan(-8);
      expect(gap).toBeLessThan(6);
    }
  });

  it('faces the cleat outward on both feet', () => {
    const { positions, indices } = leg.cleat.studs;
    let volume = 0;
    for (let t = 0; t < indices.length; t += 3) {
      const corner = (k: number) => {
        const v = indices[t + k]! * 3;
        return [positions[v]!, positions[v + 1]!, positions[v + 2]! - leg.soleMm];
      };
      const [a, b, c] = [corner(0), corner(1), corner(2)];
      volume +=
        a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) -
        a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) +
        a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
    }
    expect(volume).toBeGreaterThan(0);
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
    points(wholeLeg(ringsFromMeasurements(values, side), side).cleat.upper).reduce((a, b) =>
      b[1] > a[1] ? b : a,
    )[0];
  expect(toeX('L')).toBeGreaterThan(3);
  expect(toeX('R')).toBeCloseTo(-toeX('L'), 3);
});
