import type { Measurements } from '@forms/shared';

import { computeFitPreview, DEFAULT_TEMPLATE, profile, type GuardTemplate } from './fitPreview';
import {
  buildLegGeometry,
  ringsOf,
  smoothNormals,
  type Ring3,
  type TriangleMesh,
} from './legGeometry';
import { inward, wholeLeg, type LegMesh, type LegSide } from './legShape';
import { SLICES, sliceKey } from './library';

/**
 * The guard as a solid, fitted to a leg given as rings by the CAD model's own
 * steps (SCAN-V3-PLAN.md 6a.2): the leg surface between S1 and S4, reaching a
 * set way round each side of the crest, offset by clearance plus liner, then
 * thickened. Flat ends, rounded sides. A drawing aid only: the made guard comes
 * from the CAD model, never from this.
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

const U_STEPS = 40;
const V_STEPS = 40;
const CORNER_STEPS = 6;
const EDGE_STEPS = 8;
const END_STEPS = 3;
/** Fillet where the flat ends meet the faces, as on the CAD part. */
const END_FILLET_MM = 1.6;
/** Radius of the four outline corners, as on the CAD part. */
const CORNER_MM = 6;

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
 * One closed slab between two offsets from the leg. Each height is a loop:
 * along the outer face, round one side edge, back along the inner face, round
 * the other. Offsets run square to the leg surface, as the CAD offset does.
 */
function slab(
  rings: readonly Ring3[],
  shape: GuardShape,
  side: LegSide,
  innerMm: number,
  outerMm: number,
): TriangleMesh {
  const length = rings[rings.length - 1]!.z;
  const z0 = shape.bottom * length;
  const z1 = shape.top * length;
  const half = (outerMm - innerMm) / 2;
  const mid = (outerMm + innerMm) / 2;

  const loopAt = (z: number, insetMm: number): [number, number][] => {
    const [cx, cy] = centerAt(rings, z);
    const wide = radiusAt(rings, z, Math.PI / 2);
    const front = radiusAt(rings, z, 0);
    const angle = (wrap: number) => Math.atan2(wrap * wide, front * Math.sqrt(1 - wrap ** 2));
    // +x is the inner side on a left leg and the outer side on a right one.
    const { inner, outer } = shape.wrap;
    const [minus, plus] = inward(side) > 0 ? [outer, inner] : [inner, outer];
    const notch = Math.max(0, 1 - Math.min(z - z0, z1 - z) / CORNER_MM);
    const cut = (CORNER_MM * (1 - Math.sqrt(1 - Math.min(1, notch) ** 2))) / front;
    const from = cut - angle(minus);
    const to = angle(plus) - cut;
    const on = (phi: number): [number, number] => {
      const r = radiusAt(rings, z, phi);
      return [cx + r * Math.sin(phi), cy + r * Math.cos(phi)];
    };
    const frames = Array.from({ length: U_STEPS + 1 }, (_, i) => {
      const phi = from + ((to - from) * i) / U_STEPS;
      const [ax, ay] = on(phi - 0.05);
      const [bx, by] = on(phi + 0.05);
      const d = Math.hypot(bx - ax, by - ay);
      return { p: on(phi), along: [(bx - ax) / d, (by - ay) / d] as const };
    });
    const thick = half - insetMm;
    const place = (i: number, out: number, past: number): [number, number] => {
      const { p, along } = frames[i]!;
      const off = mid + out;
      return [p[0] - along[1] * off + along[0] * past, p[1] + along[0] * off + along[1] * past];
    };
    const edge = (i: number, sign: 1 | -1) =>
      Array.from({ length: EDGE_STEPS - 1 }, (_, k) => {
        const a = (Math.PI * (k + 1)) / EDGE_STEPS;
        return place(i, sign * thick * Math.cos(a), sign * thick * Math.sin(a));
      });
    const face = Array.from({ length: U_STEPS + 1 }, (_, i) => i);
    return [
      ...face.map((i) => place(i, thick, 0)),
      ...edge(U_STEPS, 1),
      ...face.map((i) => place(U_STEPS - i, -thick, 0)),
      ...edge(0, -1),
    ];
  };

  // Rows packed into the rounded corners, then even ones between them.
  const corner = Array.from({ length: CORNER_STEPS }, (_, k) => {
    return END_FILLET_MM + (CORNER_MM - END_FILLET_MM) * (k / CORNER_STEPS) ** 1.5;
  });
  const body = [
    ...corner.map((up) => z0 + up),
    ...Array.from({ length: V_STEPS + 1 }, (_, k) => {
      return z0 + CORNER_MM + ((z1 - z0 - 2 * CORNER_MM) * k) / V_STEPS;
    }),
    ...corner.map((down) => z1 - down).reverse(),
  ].map((z) => ({ z, inset: 0 }));
  // Bottom fillet, body, top fillet: inset is largest right at each flat end.
  const ends = Array.from({ length: END_STEPS }, (_, k) => {
    const a = (Math.PI / 2) * ((k + 1) / END_STEPS);
    return { up: END_FILLET_MM * Math.sin(a), inset: END_FILLET_MM * (1 - Math.cos(a)) };
  });
  const levels = [
    ...[...ends].reverse().map((e) => ({ z: z0 + END_FILLET_MM - e.up, inset: e.inset })),
    ...body,
    ...ends.map((e) => ({ z: z1 - END_FILLET_MM + e.up, inset: e.inset })),
  ];
  const loops = levels.map(({ z, inset }) => loopAt(z, inset).map(([x, y]) => [x, y, z]));
  const n = loops[0]!.length;
  const caps = [loops[0]!, loops[loops.length - 1]!];
  const positions = new Float32Array([...loops, ...caps].flat(2));

  const indices: number[] = [];
  for (let row = 0; row < loops.length - 1; row++) {
    for (let i = 0; i < n; i++) {
      const a = row * n + i;
      const b = row * n + ((i + 1) % n);
      // Seen from the front (+y), +x runs left, so this order faces outward.
      indices.push(a, a + n, b + n, a, b + n, b);
    }
  }
  // The flat ends have their own vertices, so their rim stays crisp. Point i of
  // the loop faces point (last - i) across the thickness.
  const last = 2 * U_STEPS + 1 + EDGE_STEPS - 1;
  const across = (i: number) => (((last - i) % n) + n) % n;
  caps.forEach((_, cap) => {
    const base = (loops.length + cap) * n;
    const start = -(EDGE_STEPS / 2 - 1);
    for (let i = start; i < U_STEPS + EDGE_STEPS / 2; i++) {
      const [a, b] = [base + ((i + n) % n), base + ((i + 1 + n) % n)];
      const [c, d] = [base + across(i + 1), base + across(i)];
      if (cap === 0) indices.push(a, b, c, a, c, d);
      else indices.push(a, c, b, a, d, c);
    }
  });
  const index = new Uint16Array(indices);
  const normals = new Float32Array(positions.length);
  smoothNormals(positions, index, 0, index.length / 3, normals);
  return { positions, normals, indices: index };
}

export function guardMeshes(
  rings: readonly Ring3[],
  shape: GuardShape,
  side: LegSide = 'R',
): GuardMeshes {
  if (!(shape.bottom >= 0 && shape.top <= 1 && shape.bottom < shape.top)) {
    throw new RangeError('guard coverage must satisfy 0 <= bottom < top <= 1');
  }
  const inner = shape.clearanceMm;
  const seam = inner + shape.linerMm;
  return {
    liner: slab(rings, shape, side, inner, seam),
    shell: slab(rings, shape, side, seam, seam + shape.shellMm),
  };
}

const RING_COUNT = 41;
const RING_POINTS = 48;
/** How far the front of the leg draws in toward the shin ridge: set so the
 * outline falls away from the crest like the slices of MVP 1. */
const RIDGE = 0.34;
const CALF_LEAN = 0.07;

/**
 * Leg rings from the 25 measurements alone, for scans with no leg model. The
 * crest line is straight and depth goes behind it, because a shin is nearly
 * straight and the calf is what swells. Between the measured width and depth
 * the outline is a typical leg: the front narrows to the shin ridge and the
 * calf leans inward. Neither changes a measured value.
 */
export function ringsFromMeasurements(values: Measurements, side: LegSide = 'R'): Ring3[] {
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
        const ahead = Math.max(0, Math.sin(a));
        const behind = Math.max(0, -Math.sin(a));
        const lean = CALF_LEAN * width(t) * behind ** 2 * Math.exp(-(((t - 0.68) / 0.22) ** 2));
        return [
          (width(t) / 2) * Math.cos(a) * (1 - RIDGE * ahead ** 2) + inward(side) * lean,
          cy + (depth(t) / 2) * Math.sin(a),
        ];
      }),
    };
  });
}

export interface FittedGuard {
  leg: LegMesh;
  /** Null while the leg is shown on its own (still measuring). */
  guard: GuardMeshes | null;
  legLengthMm: number;
}

function fitted(rings: Ring3[], shape: GuardShape, side: LegSide): FittedGuard {
  return {
    leg: wholeLeg(rings, side),
    guard: guardMeshes(rings, shape, side),
    legLengthMm: rings[rings.length - 1]!.z,
  };
}

/** From a validated leg model, once the app is served one. */
export function fitGuardToModel(value: unknown, template: GuardTemplate): FittedGuard | null {
  const model = buildLegGeometry(value);
  return model.ok ? fitted(ringsOf(model.model), template, model.model.leg) : null;
}

/** Null when measurements are missing or unusable: draw nothing, never a guess. */
export function fitGuard(
  values: Partial<Measurements> | undefined,
  template: GuardTemplate,
  side: LegSide = 'R',
): FittedGuard | null {
  if (!values) return null;
  const preview = computeFitPreview(values, template);
  if (!preview.ok) return null;
  return fitted(ringsFromMeasurements(values as Measurements, side), template, side);
}

const PLAIN_LEG = { length: 380, widths: [66, 84, 102, 100], depths: [74, 94, 114, 108] };

function plainRings(side: LegSide): Ring3[] {
  const values = { Leg_Length: PLAIN_LEG.length } as Measurements;
  SLICES.forEach((slice, i) => {
    values[sliceKey(slice, 'OW')] = PLAIN_LEG.widths[i]!;
    values[sliceKey(slice, 'OD')] = PLAIN_LEG.depths[i]!;
  });
  return ringsFromMeasurements(values, side);
}

/** A made-up leg for the measuring state. Never presented as the customer's. */
export function plainLeg(side: LegSide = 'R'): FittedGuard {
  return { ...sampleGuard(DEFAULT_TEMPLATE, side), guard: null };
}

/** The guard on that same made-up leg, to show it in color before any scan. */
export function sampleGuard(template: GuardTemplate, side: LegSide = 'R'): FittedGuard {
  return fitted(plainRings(side), template, side);
}
