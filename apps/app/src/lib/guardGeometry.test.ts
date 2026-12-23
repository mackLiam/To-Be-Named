import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Measurements } from '@forms/shared';

import { GUARD_TEMPLATES } from './fitPreview';
import {
  fitGuard,
  fitGuardToModel,
  guardMeshes,
  plainLeg,
  ringsFromMeasurements,
} from './guardGeometry';
import type { TriangleMesh } from './legGeometry';
import { SLICE_DIMS, SLICES, sliceKey } from './library';

const values = { Leg_Length: 390 } as Measurements;
SLICES.forEach((slice, i) => {
  for (const dim of SLICE_DIMS) values[sliceKey(slice, dim)] = 68 + i * 12;
});
const club = GUARD_TEMPLATES.club;

function range(mesh: TriangleMesh, axis: number): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = axis; i < mesh.positions.length; i += 3) {
    lo = Math.min(lo, mesh.positions[i]!);
    hi = Math.max(hi, mesh.positions[i]!);
  }
  return [lo, hi];
}

/** Six times the enclosed volume; positive only when faces point outward. */
function signedVolume({ positions: p, indices }: TriangleMesh): number {
  let sum = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i]! * 3, indices[i + 1]! * 3, indices[i + 2]! * 3];
    sum +=
      p[a]! * (p[b + 1]! * p[c + 2]! - p[b + 2]! * p[c + 1]!) +
      p[a + 1]! * (p[b + 2]! * p[c]! - p[b]! * p[c + 2]!) +
      p[a + 2]! * (p[b]! * p[c + 1]! - p[b + 1]! * p[c]!);
  }
  return sum;
}

describe('fitGuard', () => {
  const fitted = fitGuard(values, club)!;
  const { shell: shellMesh, liner } = fitted.guard!;

  it('draws finite, outward-facing solids', () => {
    for (const mesh of [fitted.leg, shellMesh, liner]) {
      expect([...mesh.positions, ...mesh.normals].every(Number.isFinite)).toBe(true);
      expect(Math.max(...mesh.indices)).toBeLessThan(mesh.positions.length / 3);
      expect(signedVolume(mesh)).toBeGreaterThan(0);
    }
  });

  it('covers the template band of the leg, with flat ends', () => {
    const [lo, hi] = range(shellMesh, 2);
    expect(lo).toBeCloseTo(club.bottom * 390, 3);
    expect(hi).toBeCloseTo(club.top * 390, 3);
  });

  it('sits in front of the leg and never wraps to the back', () => {
    const shell = range(shellMesh, 1);
    const ys = ringsFromMeasurements(values).flatMap((r) => r.points.map(([, y]) => y));
    const leg = [Math.min(...ys), Math.max(...ys)] as const;
    expect(shell[1]).toBeGreaterThan(leg[1]);
    expect(shell[0]).toBeGreaterThan(leg[0] + 20);
  });

  it('keeps every shell point outside the leg', () => {
    const rings = ringsFromMeasurements(values);
    const p = shellMesh.positions;
    for (let i = 0; i < p.length; i += 3) {
      const ring = rings.reduce((best, r) =>
        Math.abs(r.z - p[i + 2]!) < Math.abs(best.z - p[i + 2]!) ? r : best,
      );
      const [cx, cy] = ring.center;
      const aim = Math.atan2(p[i + 1]! - cy, p[i]! - cx);
      const under = ring.points.reduce((best, q) => {
        const off = ([x, y]: [number, number]) => 1 - Math.cos(Math.atan2(y - cy, x - cx) - aim);
        return off(q) < off(best) ? q : best;
      });
      expect(Math.hypot(p[i]! - cx, p[i + 1]! - cy)).toBeGreaterThan(
        Math.hypot(under[0] - cx, under[1] - cy),
      );
    }
  });

  it('puts the foam behind the shell, the same height', () => {
    expect(range(liner, 1)[1]).toBeLessThan(range(shellMesh, 1)[1]);
    expect(range(liner, 2)[0]).toBeCloseTo(range(shellMesh, 2)[0], 3);
    expect(range(liner, 2)[1]).toBeCloseTo(range(shellMesh, 2)[1], 3);
  });

  it('reaches further round the outside of either leg', () => {
    const right = range(shellMesh, 0);
    const left = range(fitGuard(values, club, 'L')!.guard!.shell, 0);
    expect(right[1]).toBeGreaterThan(-right[0]);
    expect(-left[0]).toBeGreaterThan(left[1]);
    expect(left[0]).toBeCloseTo(-right[1], 3);
  });

  it('draws nothing for missing or unusable measurements', () => {
    expect(fitGuard(undefined, club)).toBeNull();
    expect(fitGuard({ Leg_Length: 390 }, club)).toBeNull();
    expect(fitGuard({ ...values, S2_OW: Number.NaN }, club)).toBeNull();
  });
});

describe('ringsFromMeasurements', () => {
  it('keeps the measured width and depth while shaping the outline', () => {
    for (const side of ['L', 'R'] as const) {
      const rings = ringsFromMeasurements(values, side);
      const at = rings[16]!; // 0.4 of the way up, where S2 was measured
      const xs = at.points.map(([x]) => x);
      const ys = at.points.map(([, y]) => y);
      expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(values.S2_OD, 1);
      expect(Math.abs(Math.max(...xs) - Math.min(...xs) - values.S2_OW)).toBeLessThan(1);
    }
  });
});

describe('guardMeshes', () => {
  it('rejects a band outside the leg', () => {
    const rings = ringsFromMeasurements(values);
    for (const [bottom, top] of [
      [0.5, 0.5],
      [-0.1, 0.5],
      [0.2, 1.1],
      [Number.NaN, 0.5],
    ] as const) {
      expect(() => guardMeshes(rings, { ...club, bottom, top })).toThrow(RangeError);
    }
  });
});

describe('fitGuardToModel', () => {
  const model = JSON.parse(
    readFileSync(
      join(
        __dirname,
        '../../../../packages/shared/tests/fixtures/leg-model-v1/valid-python-output.json',
      ),
      'utf8',
    ),
  ) as Record<string, unknown>;

  it('fits a scanned leg model', () => {
    const fitted = fitGuardToModel(model, club)!;
    expect(fitted.legLengthMm).toBeCloseTo(model.leg_length_mm as number, 3);
    expect(signedVolume(fitted.guard!.shell)).toBeGreaterThan(0);
    expect([...fitted.guard!.shell.positions].every(Number.isFinite)).toBe(true);
  });

  it('draws nothing for an invalid model', () => {
    expect(fitGuardToModel({ ...model, rings: [] }, club)).toBeNull();
  });
});

describe('plainLeg', () => {
  it('is a leg with no guard on it', () => {
    expect(plainLeg().guard).toBeNull();
    expect(signedVolume(plainLeg().leg)).toBeGreaterThan(0);
  });
});
