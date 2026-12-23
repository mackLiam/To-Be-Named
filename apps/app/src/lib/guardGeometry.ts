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
export type Coverage = Pick<GuardTemplate, 'bottom' | 'top' | 'wrap'> & {
  /** Times as far round each side as `wrap` says. */
  spread?: number;
  /** Radians the whole guard is turned round the leg, toward its outside. */
  around?: number;
};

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
  const at = (i: number) => ringRadii(rings[Math.min(last, Math.max(0, i))]!)(phi);
  return catmull(at(k - 1), at(k), at(k + 1), at(k + 2), s);
}

const TURN = 2 * Math.PI;
const wrapped = (v: number) => ((v % TURN) + TURN) % TURN;

/** The radius of one ring at any angle. */
function ringRadii(ring: Ring3): (phi: number) => number {
  const [cx, cy] = ring.center;
  const polar = ring.points.map(([x, y]) => ({
    r: Math.hypot(x - cx, y - cy),
    a: Math.atan2(y - cy, x - cx),
  }));
  const n = polar.length;
  const p = (i: number) => polar[((i % n) + n) % n]!;
  return (phi) => {
    const target = Math.PI / 2 - phi;
    // Points run counter-clockwise, so the bracketing pair is the first whose
    // span contains the target angle.
    for (let i = 0; i < n; i++) {
      const span = wrapped(p(i + 1).a - p(i).a);
      const into = wrapped(target - p(i).a);
      if (into <= span && span > 0) {
        return catmull(p(i - 1).r, p(i).r, p(i + 1).r, p(i + 2).r, into / span);
      }
    }
    return p(0).r;
  };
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
const HEIGHTS = 96;
const TURNS = 128;

interface Skin {
  length: number;
  radius: (z: number, phi: number) => number;
  center: (z: number) => [number, number];
}

/** The leg surface looked up once all over, because finding a radius among the rings is
 * slow and a guard being dragged asks for thousands of them many times a second. */
function skinOf(rings: readonly Ring3[]): Skin {
  const length = rings[rings.length - 1]!.z;
  const table = new Float32Array((HEIGHTS + 1) * TURNS);
  const last = rings.length - 1;
  const radii = rings.map((ring) => {
    const radius = ringRadii(ring);
    return Array.from({ length: TURNS }, (_, k) => radius((TURN * k) / TURNS));
  });
  let below = 0;
  for (let row = 0; row <= HEIGHTS; row++) {
    const z = (length * row) / HEIGHTS;
    while (below < last - 1 && z > rings[below + 1]!.z) below++;
    const [a, b] = [rings[below]!, rings[below + 1]!];
    const s = Math.min(1, Math.max(0, (z - a.z) / (b.z - a.z)));
    const at = (i: number) => radii[Math.min(last, Math.max(0, i))]!;
    const [p, q, r, t] = [at(below - 1), at(below), at(below + 1), at(below + 2)];
    for (let k = 0; k < TURNS; k++) {
      table[row * TURNS + k] = catmull(p[k]!, q[k]!, r[k]!, t[k]!, s);
    }
  }
  const along = (row: number, k: number, s: number) => {
    const at = Math.min(HEIGHTS, Math.max(0, row)) * TURNS;
    const p = (i: number) => table[at + ((i + TURNS) % TURNS)]!;
    return catmull(p(k - 1), p(k), p(k + 1), p(k + 2), s);
  };
  return {
    length,
    center: (z) => centerAt(rings, z),
    radius(z, phi) {
      const r = Math.min(HEIGHTS, Math.max(0, (z / length) * HEIGHTS));
      const row = Math.min(HEIGHTS - 1, Math.floor(r));
      const c = ((phi / TURN) * TURNS + TURNS) % TURNS;
      const k = Math.floor(c);
      const [s, t] = [c - k, r - row];
      return catmull(
        along(row - 1, k, s),
        along(row, k, s),
        along(row + 1, k, s),
        along(row + 2, k, s),
        t,
      );
    },
  };
}

/** x, y and the way out of the skin (nx, ny) at each point of the grid. */
type Grid = Float32Array;

/** The model's point between the front and the inner edge, as a share of the way. */
const INNER_SHIN = 0.58;
/** No edge goes farther round than this: past it a stiff guard could not be put on. */
const FARTHEST = 1.45;
const SLICES_MADE = [0, 1 / 3, 2 / 3, 1] as const;
/** How far off the skin the closest spot of a guard rests, on top of the design's own. */
const REST_MM = -0.4;

type Point = [number, number];

/** A cubic through four points, by distance between them, straight at the ends. */
function through(points: readonly Point[]): (s: number) => Point {
  const at = [0];
  for (let i = 1; i < 4; i++) {
    const [p, q] = [points[i - 1]!, points[i]!];
    at.push(at[i - 1]! + Math.max(1e-3, Math.hypot(q[0] - p[0], q[1] - p[1])));
  }
  const h = [at[1]!, at[2]! - at[1]!, at[3]! - at[2]!] as const;
  const bends = ([0, 1] as const).map((k) => {
    const rise = (i: number) => (points[i + 1]![k] - points[i]![k]) / h[i]!;
    const [r1, r2] = [6 * (rise(1) - rise(0)), 6 * (rise(2) - rise(1))];
    const [d1, d2] = [2 * (h[0] + h[1]), 2 * (h[1] + h[2])];
    const det = d1 * d2 - h[1] ** 2;
    return [0, (r1 * d2 - r2 * h[1]) / det, (r2 * d1 - r1 * h[1]) / det, 0];
  });
  return (s) => {
    // s: 0 at the first point, 1 at the third (the front), 2 at the last.
    const x = s <= 1 ? s * at[2]! : at[2]! + (s - 1) * h[2];
    const i = x < at[1]! ? 0 : x < at[2]! ? 1 : 2;
    const [w, v] = [at[i + 1]! - x, x - at[i]!];
    return ([0, 1] as const).map((k) => {
      const [m, n] = [bends[k]![i]!, bends[k]![i + 1]!];
      return (
        (m * w ** 3 + n * v ** 3) / (6 * h[i]!) +
        (points[i]![k] / h[i]! - (m * h[i]!) / 6) * w +
        (points[i + 1]![k] / h[i]! - (n * h[i]!) / 6) * v
      );
    }) as Point;
  };
}

/** The one cubic through values at SLICES_MADE. */
function loftWeights(v: number) {
  return SLICES_MADE.map((own, i) =>
    SLICES_MADE.reduce((w, other, j) => (i === j ? w : (w * (v - other)) / (own - other)), 1),
  );
}

interface Slices {
  /** mm above the ankle. */
  heights: number[];
  /** The leg's front point at each height. */
  fronts: Point[];
  /** Across the front toward the outside, and straight into the leg: one pair for all four. */
  across: Point;
  back: Point;
  /** Inner edge, inner shin, front, outer edge at each height, as [across, back] mm. */
  points: Point[][];
}

/** The four points at four heights that the CAD model is given (SCAN-V3-PLAN.md 6a.2). */
function slicesOf(skin: Skin, cover: Coverage, side: LegSide): Slices {
  // +x is the inner side on a left leg and the outer side on a right one.
  const outward = -inward(side);
  const { spread = 1, around = 0, wrap } = cover;
  const heights = SLICES_MADE.map(
    (v) => (cover.bottom + (cover.top - cover.bottom) * v) * skin.length,
  );
  const on = (z: number, phi: number): Point => {
    const [cx, cy] = skin.center(z);
    const r = skin.radius(z, phi);
    return [cx + r * Math.sin(phi), cy + r * Math.cos(phi)];
  };
  const turned = outward * around;
  const fronts = heights.map((z) => on(z, turned));

  let [ax, ay] = [0, 0];
  for (const z of heights) {
    const [p, q] = [on(z, turned - outward * 0.12), on(z, turned + outward * 0.12)];
    ax += q[0] - p[0];
    ay += q[1] - p[1];
  }
  const long = Math.hypot(ax, ay);
  [ax, ay] = [ax / long, ay / long];
  const [bx, by] = [outward * ay, -outward * ax];

  const points = heights.map((z, i) => {
    const [fx, fy] = fronts[i]!;
    const wide = (skin.radius(z, Math.PI / 2) + skin.radius(z, -Math.PI / 2)) / 2;
    const front = skin.radius(z, 0);
    /** The leg's surface at a share of the way to an edge, seen from the front point. By
     * angle, not by width: where the leg turns back, a hair of width is a lot of depth. */
    const reach = (share: number, way: 1 | -1, part = 1): Point => {
      const edge = Math.atan2(share * wide, front * Math.sqrt(1 - share ** 2));
      const [x, y] = on(z, turned + way * outward * part * Math.min(edge * spread, FARTHEST));
      return [(x - fx) * ax + (y - fy) * ay, (x - fx) * bx + (y - fy) * by];
    };
    const inner = reach(wrap.inner, -1);
    return [inner, reach(wrap.inner, -1, INNER_SHIN), [0, 0] as Point, reach(wrap.outer, 1)];
  });
  return { heights, fronts, across: [ax, ay], back: [bx, by], points };
}

/** What the CAD model is sent for a guard here, mm. `Leg_Length` is not the leg's: the
 * model puts its slices at 0.2 to 0.8 of it, so it says how far apart they are. */
export function modelValues(
  { rings, side }: Pick<FittedLeg, 'rings' | 'side'>,
  cover: Coverage = DEFAULT_TEMPLATE,
): Measurements {
  const { heights, points } = slicesOf(skinOf(rings), cover, side);
  const values = { Leg_Length: (heights[3]! - heights[0]!) / 0.6 } as Measurements;
  SLICES.forEach((slice, i) => {
    const [calf, shin, , outer] = points[i]!;
    values[sliceKey(slice, 'ICW')] = -calf![0];
    values[sliceKey(slice, 'ICD')] = calf![1];
    values[sliceKey(slice, 'ISW')] = -shin![0];
    values[sliceKey(slice, 'ISD')] = shin![1];
    values[sliceKey(slice, 'OW')] = outer![0];
    values[sliceKey(slice, 'OD')] = outer![1];
  });
  return values;
}

/**
 * The inside of the guard as a grid: how far round (u, -1 at the inner edge to 1 at the
 * outer), how far up (v, 0 to 1), to the surface there and the way out of it.
 *
 * Built the way the CAD model builds it, not shrunk onto the skin: at four heights a curve
 * through four points of the leg, one surface through the four curves, and a dead straight
 * front. So it is stiff, and shows the small gaps a made guard has.
 */
function insideOf(skin: Skin, cover: Coverage, side: LegSide): Grid {
  const grid = new Float32Array((ROWS + 1) * (COLUMNS + 1) * 4);
  const outward = -inward(side);
  const {
    heights,
    fronts,
    across: [ax, ay],
    back: [bx, by],
    points,
  } = slicesOf(skin, cover, side);
  const curves = points.map(through);

  // The straight front line that lies closest to the leg's own.
  const line = ([0, 1] as const).map((k) => {
    const mean = fronts.reduce((sum, p) => sum + p[k], 0) / 4;
    const slope =
      SLICES_MADE.reduce((sum, v, i) => sum + (v - 0.5) * fronts[i]![k], 0) /
      SLICES_MADE.reduce((sum, v) => sum + (v - 0.5) ** 2, 0);
    return (v: number) => mean + slope * (v - 0.5);
  });

  const wide = COLUMNS + 1;
  const normals = () => {
    for (let at = 0; at < grid.length; at += 4) {
      const column = (at / 4) % wide;
      const [p, q] = [at - (column > 0 ? 4 : 0), at + (column < COLUMNS ? 4 : 0)];
      const [dx, dy] = [grid[q]! - grid[p]!, grid[q + 1]! - grid[p + 1]!];
      const d = outward * (Math.hypot(dx, dy) || 1);
      grid[at + 2] = -dy / d;
      grid[at + 3] = dx / d;
    }
  };
  const heightOf = (row: number) => heights[0]! + ((heights[3]! - heights[0]!) * row) / ROWS;
  /** How far it stands off the skin there; negative is into it. */
  const clear = (at: number) => {
    const z = heightOf(Math.floor(at / 4 / wide));
    const [cx, cy] = skin.center(z);
    const [x, y] = [grid[at]! - cx, grid[at + 1]! - cy];
    return Math.hypot(x, y) - skin.radius(z, Math.atan2(x, y));
  };

  for (let row = 0; row <= ROWS; row++) {
    const v = row / ROWS;
    const weights = loftWeights(v);
    for (let column = 0; column <= COLUMNS; column++) {
      let [across, back] = [0, 0];
      curves.forEach((curve, i) => {
        const [c, d] = curve((2 * column) / COLUMNS);
        across += weights[i]! * c;
        back += weights[i]! * d;
      });
      const at = (row * wide + column) * 4;
      grid[at] = line[0]!(v) + across * ax + back * bx;
      grid[at + 1] = line[1]!(v) + across * ay + back * by;
    }
  }
  normals();

  // Pressed on: slid and tilted, never bent, to where it lies closest all over.
  const a = [0, 0, 0, 0].map(() => [0, 0, 0, 0, 0]);
  for (let at = 0; at < grid.length; at += 4 * 3) {
    const v = Math.floor(at / 4 / wide) / ROWS - 0.5;
    const [nx, ny] = [grid[at + 2]!, grid[at + 3]!];
    const row = [nx, ny, nx * v, ny * v, -clear(at)];
    for (let i = 0; i < 4; i++) for (let k = 0; k < 5; k++) a[i]![k]! += row[i]! * row[k]!;
  }
  for (let i = 0; i < 4; i++) {
    a[i]![i]! += 1e-3 * grid.length; // keeps a nearly flat guard from sliding off sideways
    for (let j = 0; j < 4; j++) {
      if (j === i) continue;
      const f = a[j]![i]! / a[i]![i]!;
      for (let k = i; k < 5; k++) a[j]![k]! -= f * a[i]![k]!;
    }
  }
  const [sx, sy, tx, ty] = a.map((row, i) => row[4]! / row[i]!) as [number, number, number, number];
  for (let at = 0; at < grid.length; at += 4) {
    const v = Math.floor(at / 4 / wide) / ROWS - 0.5;
    grid[at]! += sx + tx * v;
    grid[at + 1]! += sy + ty * v;
  }
  let lift = 0;
  for (let at = 0; at < grid.length; at += 4) lift = Math.max(lift, REST_MM - clear(at));
  // It rests on the leg where the leg stands out most, instead of sinking in there.
  for (let at = 0; at < grid.length; at += 4) {
    grid[at] = grid[at]! + grid[at + 2]! * lift;
    grid[at + 1] = grid[at + 1]! + grid[at + 3]! * lift;
  }
  return grid;
}

/** Every vertex of a part (u, v, h) to its place on the leg. */
function place(uvh: Float32Array, grid: Grid, z0: number, z1: number, out: Float32Array): void {
  const wide = (COLUMNS + 1) * 4;
  for (let i = 0; i < uvh.length; i += 3) {
    const v = uvh[i + 1]!;
    const h = uvh[i + 2]!;
    // A little past the edge the skin goes on in a straight line.
    const c = ((uvh[i]! + 1) / 2) * COLUMNS;
    const r = Math.min(1, Math.max(0, v)) * ROWS;
    const column = Math.min(COLUMNS - 1, Math.max(0, Math.floor(c)));
    const row = Math.min(ROWS - 1, Math.floor(r));
    const s = c - column;
    const t = r - row;
    const a = row * wide + column * 4;
    const b = a + wide;
    const [wa, wb, wc, wd] = [(1 - s) * (1 - t), s * (1 - t), (1 - s) * t, s * t];
    const x = grid[a]! * wa + grid[a + 4]! * wb + grid[b]! * wc + grid[b + 4]! * wd;
    const y = grid[a + 1]! * wa + grid[a + 5]! * wb + grid[b + 1]! * wc + grid[b + 5]! * wd;
    const nx = grid[a + 2]! * wa + grid[a + 6]! * wb + grid[b + 2]! * wc + grid[b + 6]! * wd;
    const ny = grid[a + 3]! * wa + grid[a + 7]! * wb + grid[b + 3]! * wc + grid[b + 7]! * wd;
    const n = Math.sqrt(nx * nx + ny * ny);
    out[i] = x + (nx / n) * h;
    out[i + 1] = y + (ny / n) * h;
    out[i + 2] = z0 + v * (z1 - z0);
  }
}

/** Corners sharper than this stay crisp; anything gentler is shaded smooth. */
const CREASE = Math.cos((35 * Math.PI) / 180);

/** Per face, its normal times twice its area. */
function faceNormals(points: Float32Array, corners: Uint16Array, out: Float32Array): void {
  for (let f = 0; f < corners.length; f += 3) {
    const a = corners[f]! * 3;
    const b = corners[f + 1]! * 3;
    const c = corners[f + 2]! * 3;
    const ux = points[b]! - points[a]!;
    const uy = points[b + 1]! - points[a + 1]!;
    const uz = points[b + 2]! - points[a + 2]!;
    const vx = points[c]! - points[a]!;
    const vy = points[c + 1]! - points[a + 1]!;
    const vz = points[c + 2]! - points[a + 2]!;
    out[f] = uy * vz - uz * vy;
    out[f + 1] = uz * vx - ux * vz;
    out[f + 2] = ux * vy - uy * vx;
  }
}

/** Which faces are shaded together at each corner: `faces` from starts[i] to starts[i + 1].
 * Found once per guard, so moving it never changes what is an edge. */
function creases(faces: Float32Array, corners: Uint16Array, vertices: number) {
  const around: number[][] = Array.from({ length: vertices }, () => []);
  corners.forEach((v, corner) => around[v]!.push(Math.floor(corner / 3) * 3));
  const length = (f: number) => Math.hypot(faces[f]!, faces[f + 1]!, faces[f + 2]!) || 1;
  const starts = new Uint32Array(corners.length + 1);
  const joined: number[] = [];
  corners.forEach((v, corner) => {
    const own = Math.floor(corner / 3) * 3;
    for (const f of around[v]!) {
      const dot =
        faces[f]! * faces[own]! + faces[f + 1]! * faces[own + 1]! + faces[f + 2]! * faces[own + 2]!;
      if (dot >= CREASE * length(f) * length(own)) joined.push(f);
    }
    starts[corner + 1] = joined.length;
  });
  return { starts, joined: Uint32Array.from(joined) };
}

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

/** The longest side a face may have, in u and in v. CAD parts have flat faces a
 * twelfth of the guard long, which crease and cut into the skin when bent round a leg. */
const FINEST = [0.1, 0.034] as const;
const MAX_CUTS = 5;

/** Cuts long faces up until they can bend. Neighbors cut a shared side alike, so no gap opens. */
export function bendable({ uvh, indices }: Pick<DesignMesh, 'uvh' | 'indices'>) {
  const points = Array.from(uvh);
  let faces: number[] = Array.from(indices);
  const far = (a: number, b: number) =>
    Math.hypot(
      (points[a * 3]! - points[b * 3]!) / FINEST[0],
      (points[a * 3 + 1]! - points[b * 3 + 1]!) / FINEST[1],
    );
  for (let cut = 0; cut < MAX_CUTS; cut++) {
    const halves = new Map<number, number>();
    const half = (a: number, b: number): number | null => {
      if (far(a, b) <= 1) return null;
      const key = Math.min(a, b) * 65536 + Math.max(a, b);
      let at = halves.get(key);
      if (at === undefined) {
        at = points.length / 3;
        halves.set(key, at);
        for (let k = 0; k < 3; k++) points.push((points[a * 3 + k]! + points[b * 3 + k]!) / 2);
      }
      return at;
    };
    const next: number[] = [];
    for (let f = 0; f < faces.length; f += 3) {
      let [a, b, c] = [faces[f]!, faces[f + 1]!, faces[f + 2]!];
      let [ab, bc, ca] = [half(a, b), half(b, c), half(c, a)];
      // Turned until the uncut sides come last, when only some are cut.
      while ((ab === null || ca !== null) && (ab ?? bc ?? ca) !== null) {
        if (ab !== null && bc !== null && ca !== null) break;
        [a, b, c] = [b, c, a];
        [ab, bc, ca] = [bc, ca, ab];
      }
      if (ab === null) next.push(a, b, c);
      else if (bc === null) next.push(a, ab, c, ab, b, c);
      else if (ca === null) {
        next.push(ab, b, bc);
        // Across the shorter way, or it would leave slivers.
        if (far(a, bc) < far(ab, c)) next.push(a, ab, bc, a, bc, c);
        else next.push(a, ab, c, ab, bc, c);
      } else next.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
    }
    if (halves.size === 0 || points.length / 3 > 65535) break;
    faces = next;
  }
  return { uvh: Float32Array.from(points), indices: Uint16Array.from(faces) };
}

const bent = new WeakMap<DesignMesh, ReturnType<typeof bendable>>();

/** A guard on a leg, to be moved without building it again. */
export interface WornGuard {
  /** Their positions and normals are rewritten in place by the two below. */
  parts: GuardPart[];
  /** Fast enough for every frame of a drag. Shading follows with settle(). */
  move: (cover: Coverage) => void;
  settle: () => void;
}

export function wearGuard(
  { rings, side }: Pick<FittedLeg, 'rings' | 'side'>,
  design: readonly DesignMesh[],
  cover: Coverage = DEFAULT_TEMPLATE,
): WornGuard {
  const skin = skinOf(rings);
  const worn = design.map((mesh) => {
    const { id } = mesh;
    if (!bent.has(mesh)) bent.set(mesh, bendable(mesh));
    const { uvh, indices } = bent.get(mesh)!;
    // Designs are a left guard. Mirrored for the right leg, faces turn inside
    // out unless their corners are read the other way round.
    const corners = side === 'L' ? indices : indices.map((_, i) => indices[i - 2 * (i % 3) + 2]!);
    return {
      uvh,
      corners,
      points: new Float32Array(uvh.length),
      faces: new Float32Array(corners.length),
      smooth: null as ReturnType<typeof creases> | null,
      part: {
        id,
        positions: new Float32Array(corners.length * 3),
        normals: new Float32Array(corners.length * 3),
        shade: depthShade(uvh, corners),
      },
    };
  });

  function move(to: Coverage) {
    if (!(to.bottom >= 0 && to.top <= 1 && to.bottom < to.top)) {
      throw new RangeError('guard coverage must satisfy 0 <= bottom < top <= 1');
    }
    const grid = insideOf(skin, to, side);
    for (const { uvh, corners, points, part } of worn) {
      place(uvh, grid, to.bottom * skin.length, to.top * skin.length, points);
      const { positions } = part;
      for (let i = 0; i < corners.length; i++) {
        const v = corners[i]! * 3;
        positions[i * 3] = points[v]!;
        positions[i * 3 + 1] = points[v + 1]!;
        positions[i * 3 + 2] = points[v + 2]!;
      }
    }
  }

  function settle() {
    for (const w of worn) {
      const { points, corners, faces, part } = w;
      faceNormals(points, corners, faces);
      w.smooth ??= creases(faces, corners, points.length / 3);
      const { starts, joined } = w.smooth;
      for (let i = 0; i < corners.length; i++) {
        let [x, y, z] = [0, 0, 0];
        for (let k = starts[i]!; k < starts[i + 1]!; k++) {
          const f = joined[k]!;
          x += faces[f]!;
          y += faces[f + 1]!;
          z += faces[f + 2]!;
        }
        const length = Math.sqrt(x * x + y * y + z * z) || 1;
        part.normals[i * 3] = x / length;
        part.normals[i * 3 + 1] = y / length;
        part.normals[i * 3 + 2] = z / length;
      }
    }
  }

  move(cover);
  settle();
  return { parts: worn.map(({ part }) => part), move, settle };
}

/** A design on a leg, every part of it. */
export function dressLeg(
  leg: Pick<FittedLeg, 'rings' | 'side'>,
  design: readonly DesignMesh[],
  cover?: Coverage,
): GuardPart[] {
  return wearGuard(leg, design, cover).parts;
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

/**
 * Stands a leg up, knee over ankle. Scans are lined up along the front of the shin (SCAN-V3-PLAN.md 7.2),
 * which draws that front upright and leaves the ankle well ahead of the knee, as if
 * leaning back. Level slices slide over each other, so no height or section changes.
 */
export function standing(rings: readonly Ring3[]): Ring3[] {
  const middle = (ring: Ring3) => {
    const ys = ring.points.map(([, y]) => y);
    return (Math.min(...ys) + Math.max(...ys)) / 2;
  };
  const knee = rings[rings.length - 1]!;
  // Above the heel and the instep, which reach out unevenly.
  const ankle = rings.find((ring) => ring.z >= 0.1 * knee.z)!;
  const slope = (middle(ankle) - middle(knee)) / (knee.z - ankle.z);
  return rings.map(({ z, center: [cx, cy], points }) => {
    const slide = slope * z;
    return {
      z,
      center: [cx, cy + slide],
      points: points.map(([x, y]): [number, number] => [x, y + slide]),
    };
  });
}

function fitted(measured: Ring3[], side: LegSide): FittedLeg {
  const rings = standing(measured);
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
