import type { Measurements } from '@forms/shared';

import { computeFitPreview, DEFAULT_TEMPLATE, profile, type GuardTemplate } from './fitPreview';
import {
  buildLegGeometry,
  ringsOf,
  smoothNormals,
  tubeMesh,
  type Ring3,
  type TriangleMesh,
} from './legGeometry';
import { SLICES, sliceKey } from './library';

/**
 * The guard as a solid, fitted to a leg given as rings: a curved shell over a
 * slightly wider liner, the build of the MVP CAD part. A drawing aid only.
 * The made guard comes from the CAD model, never from this.
 *
 * Same frame as legGeometry.ts: mm, y anterior, z up from the ankle.
 */

export interface GuardMeshes {
  shell: TriangleMesh;
  liner: TriangleMesh;
}

type GuardShape = Pick<
  GuardTemplate,
  'bottom' | 'top' | 'wrap' | 'clearanceMm' | 'linerMm' | 'shellMm'
>;

const U_STEPS = 36;
const V_STEPS = 48;
/** Top and bottom edges bow outward at the crest by this much, as on the CAD part. */
const CROWN_MM = 4;
const CORNER_MM = 7;
/** How far the liner shows past the shell, all round. */
const LINER_REVEAL_MM = 2.5;

/** Radius of the leg surface at height z and angle phi from the crest (+y), toward +x. */
function radiusAt(rings: readonly Ring3[], z: number, phi: number): number {
  const last = rings.length - 1;
  let k = 0;
  while (k < last - 1 && z > rings[k + 1]!.z) k++;
  const a = rings[k]!;
  const b = rings[k + 1]!;
  const s = Math.min(1, Math.max(0, (z - a.z) / (b.z - a.z)));
  const at = (i: number) => ringRadius(rings[Math.min(last, Math.max(0, i))]!, phi);
  return catmull(at(k - 1), at(k), at(k + 1), at(k + 2), s);
}

function ringRadius(ring: Ring3, phi: number): number {
  const n = ring.points.length;
  const [cx, cy] = ring.center;
  const polar = (i: number) => {
    const [x, y] = ring.points[((i % n) + n) % n]!;
    return { r: Math.hypot(x - cx, y - cy), a: Math.atan2(y - cy, x - cx) };
  };
  const turn = 2 * Math.PI;
  const wrap = (v: number) => ((v % turn) + turn) % turn;
  const target = Math.PI / 2 - phi;
  // Points run counter-clockwise, so the bracketing pair is the first whose
  // span contains the target angle.
  for (let i = 0; i < n; i++) {
    const p = polar(i);
    const q = polar(i + 1);
    const span = wrap(q.a - p.a);
    const into = wrap(target - p.a);
    if (into <= span && span > 0) {
      return catmull(polar(i - 1).r, p.r, q.r, polar(i + 2).r, into / span);
    }
  }
  return polar(0).r;
}

function catmull(a: number, b: number, c: number, d: number, s: number): number {
  return b + 0.5 * s * (c - a + s * (2 * a - 5 * b + 4 * c - d + s * (3 * (b - c) + d - a)));
}

/** 0..1 samples packed toward both ends, where the edge rounds over. */
function eased(steps: number): number[] {
  return Array.from({ length: steps + 1 }, (_, i) => (1 - Math.cos((Math.PI * i) / steps)) / 2);
}

function centerAt(rings: readonly Ring3[], z: number): [number, number] {
  let k = 0;
  while (k < rings.length - 2 && z > rings[k + 1]!.z) k++;
  const a = rings[k]!;
  const b = rings[k + 1]!;
  const s = Math.min(1, Math.max(0, (z - a.z) / (b.z - a.z)));
  return [
    a.center[0] + (b.center[0] - a.center[0]) * s,
    a.center[1] + (b.center[1] - a.center[1]) * s,
  ];
}

/**
 * One closed panel between two offsets from the leg. Its thickness closes to
 * nothing at the border along a quarter circle, so the outer and inner sheets
 * share their rim and the edge reads as rounded, not cut.
 */
function panel(
  rings: readonly Ring3[],
  shape: GuardShape,
  innerMm: number,
  outerMm: number,
  growMm: number,
): TriangleMesh {
  const length = rings[rings.length - 1]!.z;
  const z0 = shape.bottom * length - growMm;
  const z1 = shape.top * length + growMm;
  const half = (outerMm - innerMm) / 2;
  const mid = (outerMm + innerMm) / 2;
  const cols = U_STEPS + 1;
  const sheet = cols * (V_STEPS + 1);
  const positions = new Float32Array(sheet * 2 * 3);
  const us = eased(U_STEPS).map((s) => 2 * s - 1);
  const vs = eased(V_STEPS);

  vs.forEach((v, row) => {
    const zEdge = z0 + v * (z1 - z0);
    const side = radiusAt(rings, zEdge, Math.PI / 2);
    const front = radiusAt(rings, zEdge, 0);
    const reach = Math.atan2(shape.wrap * side, front * Math.sqrt(1 - shape.wrap ** 2));
    const fromEnd = Math.min(v, 1 - v) * (z1 - z0);
    const notch = Math.max(0, 1 - fromEnd / CORNER_MM);
    const halfWidthMm = reach * front + growMm - CORNER_MM * (1 - Math.sqrt(1 - notch ** 2));
    us.forEach((u, col) => {
      const phi = (u * halfWidthMm) / front;
      const z = zEdge + CROWN_MM * (1 - u * u) * (2 * v - 1);
      const toBorder = Math.min(fromEnd, (1 - Math.abs(u)) * halfWidthMm);
      const rim = Math.max(0, 1 - toBorder / half);
      const swell = half * Math.sqrt(1 - rim ** 2);
      const [cx, cy] = centerAt(rings, z);
      const base = radiusAt(rings, z, phi) + mid;
      for (const [layer, r] of [
        [0, base + swell],
        [1, base - swell],
      ] as const) {
        positions.set(
          [cx + r * Math.sin(phi), cy + r * Math.cos(phi), z],
          (layer * sheet + row * cols + col) * 3,
        );
      }
    });
  });

  const indices = new Uint16Array(U_STEPS * V_STEPS * 4 * 3);
  let o = 0;
  for (let row = 0; row < V_STEPS; row++) {
    for (let col = 0; col < U_STEPS; col++) {
      const a = row * cols + col;
      const b = a + 1;
      const c = b + cols;
      const d = a + cols;
      // Seen from the front (+y), +x runs left, so this order faces outward.
      indices.set([a, c, b, a, d, c], o);
      indices.set([sheet + a, sheet + b, sheet + c, sheet + a, sheet + c, sheet + d], o + 6);
      o += 12;
    }
  }
  const normals = new Float32Array(positions.length);
  smoothNormals(positions, indices, 0, indices.length / 3, normals);
  return { positions, normals, indices };
}

export function guardMeshes(rings: readonly Ring3[], shape: GuardShape): GuardMeshes {
  if (!(shape.bottom >= 0 && shape.top <= 1 && shape.bottom < shape.top)) {
    throw new RangeError('guard coverage must satisfy 0 <= bottom < top <= 1');
  }
  const inner = shape.clearanceMm;
  const seam = inner + shape.linerMm;
  return {
    liner: panel(rings, shape, inner, seam, LINER_REVEAL_MM),
    shell: panel(rings, shape, seam, seam + shape.shellMm, 0),
  };
}

const RING_COUNT = 41;
const RING_POINTS = 48;

/**
 * Leg rings from the 25 measurements alone, for scans with no leg model. The
 * crest line is straight and depth goes behind it, because a shin is nearly
 * straight and the calf is what swells.
 */
export function ringsFromMeasurements(values: Measurements): Ring3[] {
  const length = values.Leg_Length;
  const width = profile(SLICES.map((s) => values[sliceKey(s, 'OW')]));
  const depth = profile(SLICES.map((s) => values[sliceKey(s, 'OD')]));
  const crestY = depth(0.5) / 2;
  return Array.from({ length: RING_COUNT }, (_, k) => {
    const t = k / (RING_COUNT - 1);
    const cy = crestY - depth(t) / 2;
    return {
      z: t * length,
      center: [0, cy],
      points: Array.from({ length: RING_POINTS }, (_unused, i): [number, number] => {
        const a = (2 * Math.PI * i) / RING_POINTS;
        return [(width(t) / 2) * Math.cos(a), cy + (depth(t) / 2) * Math.sin(a)];
      }),
    };
  });
}

const CAP_STEPS = 6;
const KNEE_CAP_MM = 16;
const ANKLE_CAP_MM = 8;

/** Rounds both cut ends over, so the leg reads as a form, not a pipe. */
function capped(rings: readonly Ring3[]): Ring3[] {
  const dome = (ring: Ring3, rise: number): Ring3[] =>
    Array.from({ length: CAP_STEPS }, (_, i) => {
      const a = ((i + 1) / (CAP_STEPS + 1)) * (Math.PI / 2);
      const [cx, cy] = ring.center;
      const s = Math.cos(a);
      return {
        z: ring.z + rise * Math.sin(a),
        center: ring.center,
        points: ring.points.map(([x, y]): [number, number] => [
          cx + (x - cx) * s,
          cy + (y - cy) * s,
        ]),
      };
    });
  return [
    ...dome(rings[0]!, -ANKLE_CAP_MM).reverse(),
    ...rings,
    ...dome(rings[rings.length - 1]!, KNEE_CAP_MM),
  ];
}

export interface FittedGuard {
  leg: TriangleMesh;
  /** Null while the leg is shown on its own (still measuring). */
  guard: GuardMeshes | null;
  legLengthMm: number;
}

function fitted(rings: Ring3[], shape: GuardShape): FittedGuard {
  return {
    leg: tubeMesh(capped(rings)),
    guard: guardMeshes(rings, shape),
    legLengthMm: rings[rings.length - 1]!.z,
  };
}

/** From a validated leg model, once the app is served one. */
export function fitGuardToModel(value: unknown, template: GuardTemplate): FittedGuard | null {
  const model = buildLegGeometry(value);
  return model.ok ? fitted(ringsOf(model.model), template) : null;
}

/** Null when measurements are missing or unusable: draw nothing, never a guess. */
export function fitGuard(
  values: Partial<Measurements> | undefined,
  template: GuardTemplate,
): FittedGuard | null {
  if (!values) return null;
  const preview = computeFitPreview(values, template);
  if (!preview.ok) return null;
  return fitted(ringsFromMeasurements(values as Measurements), template);
}

const PLAIN_LEG = { length: 380, widths: [66, 84, 102, 100], depths: [74, 94, 114, 108] };

function plainRings(): Ring3[] {
  const values = { Leg_Length: PLAIN_LEG.length } as Measurements;
  SLICES.forEach((slice, i) => {
    values[sliceKey(slice, 'OW')] = PLAIN_LEG.widths[i]!;
    values[sliceKey(slice, 'OD')] = PLAIN_LEG.depths[i]!;
  });
  return ringsFromMeasurements(values);
}

/** A made-up leg for the measuring state. Never presented as the customer's. */
export function plainLeg(): FittedGuard {
  return { ...sampleGuard(DEFAULT_TEMPLATE), guard: null };
}

/** The guard on that same made-up leg, to show it in color before any scan. */
export function sampleGuard(template: GuardTemplate): FittedGuard {
  return fitted(plainRings(), template);
}
