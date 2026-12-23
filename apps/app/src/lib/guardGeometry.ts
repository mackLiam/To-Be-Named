import type { Measurements } from '@forms/shared';
import type { DesignMesh } from '@forms/shared/guardDesign';

import { computeFitPreview, DEFAULT_TEMPLATE, profile, type GuardTemplate } from './fitPreview';
import { buildLegGeometry, ringsOf, type Ring3 } from './legGeometry';
import { inward, wholeLeg, type LegMesh, type LegSide } from './legShape';
import { SLICES, sliceKey } from './library';

/**
 * Real guard designs (packages/shared/src/guardDesign.ts) wrapped onto a leg
 * given as rings. A drawing aid only: the made guard comes from the CAD model.
 *
 * Same frame as legGeometry.ts: mm, y anterior, z up from the ankle.
 */

/** Which part of the leg a guard covers. */
export type Coverage = Pick<GuardTemplate, 'bottom' | 'top' | 'wrap'>;

/** One part of a guard on one leg. Three vertices per triangle, no index. */
export interface GuardPart {
  id: string;
  positions: Float32Array;
  normals: Float32Array;
  /** Grey per vertex as r, g, b: darker the deeper it sits, so ribs and grooves a
   * millimeter high still read on a phone. */
  shade: Float32Array;
}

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

const ROWS = 48;
const COLUMNS = 32;

/**
 * The leg under the guard as a grid: how far round (u, -1 at the inner edge to 1
 * at the outer), how far up (v, 0 to 1), to the skin there and the way out of it.
 * Sampled once, because a design has thousands of vertices to place.
 */
function skinUnder(rings: readonly Ring3[], cover: Coverage, side: LegSide) {
  const length = rings[rings.length - 1]!.z;
  const z0 = cover.bottom * length;
  const z1 = cover.top * length;
  // +x is the inner side on a left leg and the outer side on a right one.
  const outward = -inward(side);
  const grid = Array.from({ length: ROWS + 1 }, (_, row) => {
    const z = z0 + ((z1 - z0) * row) / ROWS;
    const [cx, cy] = centerAt(rings, z);
    const wide = radiusAt(rings, z, Math.PI / 2);
    const front = radiusAt(rings, z, 0);
    const edge = (wrap: number) => Math.atan2(wrap * wide, front * Math.sqrt(1 - wrap ** 2));
    const on = (phi: number) => {
      const r = radiusAt(rings, z, phi);
      return [cx + r * Math.sin(phi), cy + r * Math.cos(phi)] as const;
    };
    return Array.from({ length: COLUMNS + 1 }, (_unused, column) => {
      const u = (2 * column) / COLUMNS - 1;
      const phi = outward * u * edge(u < 0 ? cover.wrap.inner : cover.wrap.outer);
      const [x, y] = on(phi);
      const [ax, ay] = on(phi - 0.05);
      const [bx, by] = on(phi + 0.05);
      const d = Math.hypot(bx - ax, by - ay);
      return [x, y, -(by - ay) / d, (bx - ax) / d] as const;
    });
  });
  return (u: number, v: number, h: number): [number, number, number] => {
    // A little past the edge the skin goes on in a straight line.
    const c = ((u + 1) / 2) * COLUMNS;
    const r = Math.min(1, Math.max(0, v)) * ROWS;
    const column = Math.min(COLUMNS - 1, Math.max(0, Math.floor(c)));
    const row = Math.min(ROWS - 1, Math.floor(r));
    const [s, t] = [c - column, r - row];
    const at = (k: 0 | 1 | 2 | 3) => {
      const [low, high] = [grid[row]!, grid[row + 1]!];
      return (
        (low[column]![k] * (1 - s) + low[column + 1]![k] * s) * (1 - t) +
        (high[column]![k] * (1 - s) + high[column + 1]![k] * s) * t
      );
    };
    const [nx, ny] = [at(2), at(3)];
    const n = Math.hypot(nx, ny);
    return [at(0) + (nx / n) * h, at(1) + (ny / n) * h, z0 + v * (z1 - z0)];
  };
}

/** Corners sharper than this stay crisp; anything gentler is shaded smooth. */
const CREASE = Math.cos((35 * Math.PI) / 180);

function creased(
  points: Float32Array,
  corners: Uint16Array,
): Pick<GuardPart, 'positions' | 'normals'> {
  const count = corners.length / 3;
  const faces = new Float32Array(corners.length);
  const areas = new Float32Array(count);
  const around: number[][] = Array.from({ length: points.length / 3 }, () => []);
  for (let f = 0; f < count; f++) {
    const [a, b, c] = [corners[f * 3]! * 3, corners[f * 3 + 1]! * 3, corners[f * 3 + 2]! * 3];
    const [ux, uy, uz] = [0, 1, 2].map((k) => points[b + k]! - points[a + k]!) as Vec3;
    const [vx, vy, vz] = [0, 1, 2].map((k) => points[c + k]! - points[a + k]!) as Vec3;
    const n: Vec3 = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const area = Math.hypot(...n) || 1;
    areas[f] = area;
    faces.set([n[0] / area, n[1] / area, n[2] / area], f * 3);
    for (const v of [a, b, c]) around[v / 3]!.push(f);
  }
  const positions = new Float32Array(corners.length * 3);
  const normals = new Float32Array(corners.length * 3);
  corners.forEach((v, corner) => {
    const own = Math.floor(corner / 3) * 3;
    const sum: Vec3 = [0, 0, 0];
    for (const f of around[v]!) {
      const [x, y, z] = [faces[f * 3]!, faces[f * 3 + 1]!, faces[f * 3 + 2]!];
      if (x * faces[own]! + y * faces[own + 1]! + z * faces[own + 2]! < CREASE) continue;
      sum[0] += x * areas[f]!;
      sum[1] += y * areas[f]!;
      sum[2] += z * areas[f]!;
    }
    const length = Math.hypot(...sum) || 1;
    positions.set(points.subarray(v * 3, v * 3 + 3), corner * 3);
    normals.set([sum[0] / length, sum[1] / length, sum[2] / length], corner * 3);
  });
  return { positions, normals };
}

type Vec3 = [number, number, number];

/** How dark the deepest point of a part gets. */
const DEEPEST = 0.35;

function depthShade(uvh: Float32Array, corners: Uint16Array): Float32Array {
  let [low, high] = [Infinity, -Infinity];
  for (let i = 2; i < uvh.length; i += 3) {
    low = Math.min(low, uvh[i]!);
    high = Math.max(high, uvh[i]!);
  }
  const range = high - low || 1;
  const shade = new Float32Array(corners.length * 3);
  corners.forEach((v, corner) => {
    const up = (uvh[v * 3 + 2]! - low) / range;
    shade.fill(DEEPEST + (1 - DEEPEST) * up, corner * 3, corner * 3 + 3);
  });
  return shade;
}

/** A design on a leg, every part of it. */
export function dressLeg(
  { rings, side }: Pick<FittedLeg, 'rings' | 'side'>,
  design: readonly DesignMesh[],
  cover: Coverage = DEFAULT_TEMPLATE,
): GuardPart[] {
  if (!(cover.bottom >= 0 && cover.top <= 1 && cover.bottom < cover.top)) {
    throw new RangeError('guard coverage must satisfy 0 <= bottom < top <= 1');
  }
  const place = skinUnder(rings, cover, side);
  return design.map(({ id, uvh, indices }) => {
    const points = new Float32Array(uvh.length);
    for (let i = 0; i < uvh.length; i += 3) {
      points.set(place(uvh[i]!, uvh[i + 1]!, uvh[i + 2]!), i);
    }
    // Designs are a left guard. Mirrored for the right leg, faces turn inside
    // out unless their corners are read the other way round.
    const corners = side === 'L' ? indices : indices.map((_, i) => indices[i - 2 * (i % 3) + 2]!);
    return { id, ...creased(points, corners), shade: depthShade(uvh, corners) };
  });
}

/** The middle of a guard worn on this leg, mm in the leg's frame, to turn it about when
 * it is shown without the leg. */
export function guardMiddle(
  { rings }: Pick<FittedLeg, 'rings'>,
  cover: Coverage = DEFAULT_TEMPLATE,
): [number, number, number] {
  const z = ((cover.bottom + cover.top) / 2) * rings[rings.length - 1]!.z;
  const [cx, cy] = centerAt(rings, z);
  // It reaches from the crest back to about the middle of the leg.
  return [cx, cy + radiusAt(rings, z, 0) / 2, z];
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

export interface FittedLeg {
  leg: LegMesh;
  /** The measured outline a guard is wrapped onto. */
  rings: readonly Ring3[];
  side: LegSide;
  legLengthMm: number;
}

function fitted(rings: Ring3[], side: LegSide): FittedLeg {
  return { leg: wholeLeg(rings, side), rings, side, legLengthMm: rings[rings.length - 1]!.z };
}

/** From a validated leg model, once the app is served one. */
export function legFromModel(value: unknown): FittedLeg | null {
  const model = buildLegGeometry(value);
  return model.ok ? fitted(ringsOf(model.model), model.model.leg) : null;
}

/** Null when measurements are missing or unusable: draw nothing, never a guess. */
export function legFromMeasurements(
  values: Partial<Measurements> | undefined,
  side: LegSide,
): FittedLeg | null {
  if (!values || !computeFitPreview(values).ok) return null;
  return fitted(ringsFromMeasurements(values as Measurements, side), side);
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

/** The leg as scanned where there is a usable model of it, else drawn from its
 * measurements. */
export function customerLeg(
  model: unknown,
  values: Partial<Measurements> | undefined,
  side: LegSide,
): FittedLeg | null {
  const scanned = model === undefined ? null : legFromModel(model);
  return scanned?.side === side ? scanned : legFromMeasurements(values, side);
}

/** A made-up leg, for measuring and for trying a guard before any scan. Never
 * presented as the customer's. */
export function plainLeg(side: LegSide = 'R'): FittedLeg {
  return fitted(plainRings(side), side);
}
