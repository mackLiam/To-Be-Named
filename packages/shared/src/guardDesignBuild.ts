import { encodeGuardDesign, type DesignMesh, type GuardDesign } from './guardDesign.js';

// STL parts out of Onshape to a guard design. Runs in the admin's browser and in
// scripts/guard-design.mjs, never in the app.

export interface StlPart {
  id: string;
  name: string;
  stl: ArrayBuffer;
  /** Move the part this far toward the leg, for a model drawn pulled apart. */
  dropMm?: number;
}

export interface Triangles {
  /** x, y, z per vertex, mm. */
  positions: Float32Array;
  indices: Uint32Array;
}

/** Fewer triangles, same vertices. Injected so this package stays free of wasm. */
export type Simplify = (mesh: Triangles, targetTriangles: number) => Uint32Array;

/** The part cannot be used; the message is written for the person uploading it. */
export class GuardDesignError extends Error {}

export const MAX_STL_BYTES = 150_000_000;
const TARGET_TRIANGLES = 5000;
/** Long flat triangles would cut across a leg that curves, so none stay longer. */
const MAX_EDGE_MM = 14;
/** The skin side of every design rests this far off the leg (CAD Fit_Clearance). */
const REST_MM = 1;

/** Four points per slice, from the "MVP 1" model (SCAN-V3-PLAN.md 6a.5): across
 * from the crest and back from it. Every FORMS design is lofted over these. */
const SLICES = [
  { inner: [25, 15.6], shin: [15, 7.8], outer: [30, 13] },
  { inner: [30, 19.5], shin: [18, 10.4], outer: [38, 16.9] },
  { inner: [35, 23.4], shin: [20, 13], outer: [45, 18.2] },
  { inner: [40, 20.8], shin: [22, 11.7], outer: [50, 18.2] },
] as const;

type Point = readonly [number, number];

/** Vertices merged by position, so neighbours share corners. */
export function parseStl(buffer: ArrayBuffer): Triangles {
  if (buffer.byteLength > MAX_STL_BYTES) {
    throw new GuardDesignError('That file is too big. Export it from Onshape at medium quality.');
  }
  const view = new DataView(buffer);
  const count = buffer.byteLength >= 84 ? view.getUint32(80, true) : 0;
  if (count === 0 || buffer.byteLength !== 84 + count * 50) {
    throw new GuardDesignError('That is not a binary STL file. In Onshape choose STL, Binary.');
  }
  const seen = new Map<string, number>();
  const positions: number[] = [];
  const indices = new Uint32Array(count * 3);
  let kept = 0;
  for (let t = 0; t < count; t++) {
    const corner = (k: number) => {
      const at = 84 + t * 50 + 12 + k * 12;
      const x = view.getFloat32(at, true);
      const y = view.getFloat32(at + 4, true);
      const z = view.getFloat32(at + 8, true);
      if (!Number.isFinite(x + y + z)) {
        throw new GuardDesignError('That STL file is damaged. Export it again.');
      }
      const key = `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
      let index = seen.get(key);
      if (index === undefined) {
        index = seen.size;
        seen.set(key, index);
        positions.push(x, y, z);
      }
      return index;
    };
    const [a, b, c] = [corner(0), corner(1), corner(2)];
    if (a !== b && b !== c && c !== a) {
      indices.set([a, b, c], kept);
      kept += 3;
    }
  }
  return { positions: Float32Array.from(positions), indices: indices.slice(0, kept) };
}

/** Only the vertices still used, renumbered. */
function compact({ positions, indices }: Triangles): Triangles {
  const moved = new Map<number, number>();
  const kept: number[] = [];
  const renumbered = indices.map((i) => {
    let to = moved.get(i);
    if (to === undefined) {
      to = moved.size;
      moved.set(i, to);
      kept.push(positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!);
    }
    return to;
  });
  return { positions: Float32Array.from(kept), indices: renumbered };
}

/** Halve every edge over the limit until none is, neighbours sharing the point. */
export function splitLongEdges({ positions, indices }: Triangles, maxMm: number): Triangles {
  const points = Array.from(positions);
  let triangles = Array.from(indices);
  for (let round = 0; round < 8; round++) {
    const middles = new Map<string, number>();
    const middle = (a: number, b: number): number | null => {
      const [i, j] = [a * 3, b * 3];
      const d = Math.hypot(
        points[i]! - points[j]!,
        points[i + 1]! - points[j + 1]!,
        points[i + 2]! - points[j + 2]!,
      );
      if (d <= maxMm) return null;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      let m = middles.get(key);
      if (m === undefined) {
        m = points.length / 3;
        for (const k of [0, 1, 2]) points.push((points[i + k]! + points[j + k]!) / 2);
        middles.set(key, m);
      }
      return m;
    };
    const next: number[] = [];
    for (let i = 0; i < triangles.length; i += 3) {
      const corners = [triangles[i]!, triangles[i + 1]!, triangles[i + 2]!] as const;
      const mids = [0, 1, 2].map((k) => middle(corners[k]!, corners[(k + 1) % 3]!));
      const cut = mids.filter((m) => m !== null).length;
      // Turn the triangle so each case below is written once.
      const from =
        cut === 1 ? mids.findIndex((m) => m !== null) : (mids.findIndex((m) => m === null) + 1) % 3;
      const at = (k: number) => (from + k) % 3;
      const [a, b, c] = [corners[at(0)]!, corners[at(1)]!, corners[at(2)]!];
      const [ab, bc, ca] = [mids[at(0)]!, mids[at(1)]!, mids[at(2)]!];
      if (cut === 0) next.push(a, b, c);
      else if (cut === 1) next.push(a, ab, c, ab, b, c);
      else if (cut === 2) next.push(ab, b, bc, a, ab, bc, a, bc, c);
      else next.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
    }
    triangles = next;
    if (middles.size === 0) break;
  }
  return { positions: Float32Array.from(points), indices: Uint32Array.from(triangles) };
}

function boundsOf(meshes: readonly Triangles[]) {
  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const { positions } of meshes) {
    positions.forEach((value, i) => {
      const k = (i % 3) as 0 | 1 | 2;
      lo[k] = Math.min(lo[k], value);
      hi[k] = Math.max(hi[k], value);
    });
  }
  return { lo, hi };
}

/**
 * To across, along (ankle to knee) and forward. FORMS models come two ways: lying
 * down as designed (along y, front +z) or stood up to print (along z, front -y).
 */
function oriented(meshes: readonly Triangles[]): readonly Triangles[] {
  const { lo, hi } = boundsOf(meshes);
  const across = hi[0] - lo[0];
  const flat = hi[1] - lo[1];
  const standing = hi[2] - lo[2];
  const long = Math.max(flat, standing);
  if (long < 90 || long > 450 || across < 40 || across > 250 || across >= long) {
    throw new GuardDesignError(
      'That is not the size of a shin guard. Export the whole guard, in millimeters.',
    );
  }
  if (flat >= standing) return meshes;
  return meshes.map(({ positions, indices }) => {
    const turned = new Float32Array(positions.length);
    for (let i = 0; i < positions.length; i += 3) {
      turned.set([positions[i]!, positions[i + 2]!, -positions[i + 1]!], i);
    }
    return { positions: turned, indices };
  });
}

const HALF_STEPS = 24;
/** Knot spacing that best reproduces Onshape's own spline through these points. */
const SPACING = 0.3;

/** The slice's natural spline, sampled inner edge to crest to outer edge. */
function sliceCurve({ inner, shin, outer }: (typeof SLICES)[number]): Point[] {
  const knots: readonly Point[] = [
    [-inner[0], -inner[1]],
    [-shin[0], -shin[1]],
    [0, 0],
    [outer[0], -outer[1]],
  ];
  const h = [0, 1, 2].map((i) => {
    return Math.hypot(knots[i + 1]![0] - knots[i]![0], knots[i + 1]![1] - knots[i]![1]) ** SPACING;
  }) as [number, number, number];
  const t = [0, h[0], h[0] + h[1], h[0] + h[1] + h[2]] as const;
  const axis = (k: 0 | 1) => {
    const slope = (i: 0 | 1 | 2) => (knots[i + 1]![k] - knots[i]![k]) / h[i];
    // Second derivatives of a natural spline: zero at both ends, two unknowns.
    const [p, q, r] = [2 * (h[0] + h[1]), h[1], 2 * (h[1] + h[2])];
    const [e, f] = [6 * (slope(1) - slope(0)), 6 * (slope(2) - slope(1))];
    const det = p * r - q * q;
    const m = [0, (e * r - f * q) / det, (f * p - e * q) / det, 0] as const;
    return (at: number) => {
      const i = at <= t[1] ? 0 : at <= t[2] ? 1 : 2;
      const [x, y] = [t[i + 1]! - at, at - t[i]!];
      return (
        (m[i]! * x ** 3 + m[i + 1]! * y ** 3) / (6 * h[i]) +
        (knots[i]![k] / h[i] - (m[i]! * h[i]) / 6) * x +
        (knots[i + 1]![k] / h[i] - (m[i + 1]! * h[i]) / 6) * y
      );
    };
  };
  const [across, forward] = [axis(0), axis(1)];
  return Array.from({ length: 2 * HALF_STEPS + 1 }, (_, i) => {
    const at =
      i <= HALF_STEPS
        ? (t[2] * i) / HALF_STEPS
        : t[2] + ((t[3] - t[2]) * (i - HALF_STEPS)) / HALF_STEPS;
    return [across(at), forward(at)] as const;
  });
}

const CURVES = SLICES.map(sliceCurve);

function curveAt(v: number): Point[] {
  const last = CURVES.length - 1;
  const s = Math.min(1, Math.max(0, v)) * last;
  const k = Math.min(last - 1, Math.floor(s));
  const f = s - k;
  return CURVES[0]!.map((_, j) => {
    const mix = (c: 0 | 1) => {
      const at = (i: number) => CURVES[Math.min(last, Math.max(0, i))]![j]![c];
      const [a, b, d, e] = [at(k - 1), at(k), at(k + 1), at(k + 2)];
      return b + 0.5 * f * (d - a + f * (2 * a - 5 * b + 4 * d - e + f * (3 * (b - d) + e - a)));
    };
    return [mix(0), mix(1)] as const;
  });
}

/** Nearest place on the leg-side curve: how far round, and how far off it. */
function unwrap(curve: readonly Point[], x: number, z: number): { u: number; h: number } {
  const last = curve.length - 2;
  let best = { d: Infinity, arc: 0, h: 0 };
  let run = 0;
  let toCrest = 0;
  for (let i = 0; i <= last; i++) {
    if (i === HALF_STEPS) toCrest = run;
    const [ax, az] = curve[i]!;
    const [bx, bz] = curve[i + 1]!;
    const length = Math.hypot(bx - ax, bz - az);
    const [tx, tz] = [(bx - ax) / length, (bz - az) / length];
    let s = (x - ax) * tx + (z - az) * tz;
    // Past either end the curve goes on straight.
    if (i > 0) s = Math.max(0, s);
    if (i < last) s = Math.min(length, s);
    const [ox, oz] = [x - ax - s * tx, z - az - s * tz];
    const d = Math.hypot(ox, oz);
    if (d < best.d) best = { d, arc: run + s, h: oz * tx - ox * tz < 0 ? -d : d };
    run += length;
  }
  const from = best.arc - toCrest;
  return { u: from / (from < 0 ? toCrest : run - toCrest), h: best.h };
}

export function buildGuardDesign(parts: readonly StlPart[], simplify: Simplify): GuardDesign {
  if (parts.length === 0) throw new GuardDesignError('Add at least one part.');
  const meshes = oriented(parts.map((part) => parseStl(part.stl)));
  const { lo, hi } = boundsOf(meshes);
  let nearest = Infinity;
  const built = meshes.map((mesh, i): DesignMesh => {
    const fewer = compact({ positions: mesh.positions, indices: simplify(mesh, TARGET_TRIANGLES) });
    const { positions, indices } = splitLongEdges(fewer, MAX_EDGE_MM);
    const uvh = new Float32Array(positions.length);
    for (let p = 0; p < positions.length; p += 3) {
      const v = (positions[p + 1]! - lo[1]) / (hi[1] - lo[1]);
      const at = unwrap(curveAt(v), positions[p]!, positions[p + 2]!);
      const h = at.h - (parts[i]!.dropMm ?? 0);
      nearest = Math.min(nearest, h);
      uvh.set([at.u, v, h], p);
    }
    return { id: parts[i]!.id, name: parts[i]!.name, uvh, indices: Uint16Array.from(indices) };
  });
  // Some models leave a gap for foam that is not modeled. Seat the design on the
  // leg, so it is never drawn floating.
  for (const { uvh } of built) {
    for (let i = 2; i < uvh.length; i += 3) uvh[i] = uvh[i]! + REST_MM - nearest;
  }
  return encodeGuardDesign(built);
}
