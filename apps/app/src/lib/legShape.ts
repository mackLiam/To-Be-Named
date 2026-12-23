import { cleatOn, CLEAT_DROP_MM, type Cleat } from './cleat';
import { tubeMesh, type Ring3, type TriangleMesh } from './legGeometry';

/**
 * Everything in the 3D view that was not measured: a foot below the ankle and
 * the start of a thigh above the knee, so the picture reads as a leg. Generic
 * and cosmetic (SCAN-V3-PLAN.md 7.2); never measured from, and the guard is
 * fitted to the measured rings only.
 */

export type LegSide = 'L' | 'R';

export interface LegMesh extends TriangleMesh {
  /** Opacity per vertex: solid, dissolving above the knee. */
  alpha: Float32Array;
  /** Grey per vertex: darker in a hollow, lighter on a ridge, so muscle and bone still
   * read under a phone's flat light. */
  shade: Float32Array;
  cleat: Cleat;
  /** Height of the studs' ends in the leg frame, mm (negative: below the ankle). */
  soleMm: number;
}

const FOOT_HEIGHT = 0.24; // of leg length, like every size below
const FOOT_LENGTH = 0.65;
const FOOT_WIDTH = 0.25;
const FOOT_RINGS = 32;
const IN_BOOT = 0.6; // of the foot's height, where the skin stops
const HEEL_MM = 10;
const ANKLE_BONE_MM = 6.5;
const TENDON_MM = 3;
/** How far the little toe ends behind the big one. */
const TOE_ROUND = 1.5;
const TOE_SLANT = 0.065;
const ARCH_MM = 9;
const SOLE_EDGE_MM = 7;
const THIGH_HEIGHT = 0.26;
const THIGH_RINGS = 16;
const KNEECAP_MM = 5;

const unit = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (v: number) => unit(v) ** 2 * (3 - 2 * unit(v));
const mix = (a: number, b: number, s: number) => a + (b - a) * s;

/** Toward the other leg: +x is the player's right, so +1 on the left leg. */
export const inward = (side: LegSide): 1 | -1 => (side === 'L' ? 1 : -1);

function bounds(ring: Ring3) {
  const xs = ring.points.map(([x]) => x);
  const ys = ring.points.map(([, y]) => y);
  return {
    midX: (Math.min(...xs) + Math.max(...xs)) / 2,
    halfX: (Math.max(...xs) - Math.min(...xs)) / 2,
    back: Math.min(...ys),
    front: Math.max(...ys),
  };
}

const EASE_MM = 22;
const FINER = 4;

/** Carries the leg's own slope past its last measured ring, easing off, so what is
 * drawn on does not start with a line. `d` is the distance from that ring. */
function runOn(end: Ring3, before: Ring3, d: number, i: number): [number, number] {
  const run = (EASE_MM * (1 - Math.exp(-d / EASE_MM))) / Math.abs(end.z - before.z);
  const [x, y] = end.points[i]!;
  const [bx, by] = before.points[i]!;
  return [x + (x - bx) * run, y + (y - by) * run];
}

/** Rings between the measured ones, on a smooth curve through all of them. */
function finer(rings: readonly Ring3[]): Ring3[] {
  const at = (k: number) => rings[Math.min(rings.length - 1, Math.max(0, k))]!;
  return rings.flatMap((ring, k) => {
    if (k === rings.length - 1) return [ring];
    return Array.from({ length: FINER }, (_, step) => {
      if (step === 0) return ring;
      const s = step / FINER;
      const [a, b, c, d] = [at(k - 1), ring, at(k + 1), at(k + 2)];
      const curve = (p: number, q: number, r: number, t: number) =>
        q + 0.5 * s * (r - p + s * (2 * p - 5 * q + 4 * r - t + s * (3 * (q - r) + t - p)));
      const through = (of: (r: Ring3) => readonly number[]): [number, number] => [
        curve(of(a)[0]!, of(b)[0]!, of(c)[0]!, of(d)[0]!),
        curve(of(a)[1]!, of(b)[1]!, of(c)[1]!, of(d)[1]!),
      ];
      return {
        z: mix(b.z, c.z, s),
        center: through((r) => r.center),
        points: ring.points.map((_p, i) => through((r) => r.points[i]!)),
      };
    });
  });
}

/** Level slices from just below the ankle to the sole, highest first. */
function footRings(ankle: Ring3, above: Ring3, length: number, side: LegSide): Ring3[] {
  const { midX, halfX, back, front } = bounds(ankle);
  const n = ankle.points.length;
  const height = FOOT_HEIGHT * length;
  const toe = back + FOOT_LENGTH * length;
  return Array.from({ length: FOOT_RINGS }, (_, k) => {
    const s = (k + 1) / FOOT_RINGS;
    // The instep leaves the shin without a corner, slopes down, and rounds over the toes.
    const out = smooth(s / 0.84);
    const edge = unit((s - 0.82) / 0.18);
    const inset = SOLE_EDGE_MM * (1 - Math.sqrt(1 - edge ** 2));
    const yBack = back - HEEL_MM * smooth(s / 0.6) + inset;
    const yFront = mix(front, toe, out) - TOE_ROUND * inset;
    const half = mix(halfX, (FOOT_WIDTH * length) / 2, smooth(out)) - inset;
    const mid = (yBack + yFront) / 2;
    const points = Array.from({ length: n }, (_unused, i): [number, number] => {
      const a = (2 * Math.PI * i) / n;
      const v = Math.sin(a);
      const c = Math.cos(a);
      // Narrow at the heel and the waist, widest at the ball.
      const heelToBall = mix(1, 0.76 + 0.36 * smooth((v + 0.35) / 0.85), out);
      const x =
        midX +
        half * heelToBall * Math.sign(c) * Math.abs(c) ** mix(1, 0.86, out) +
        // The big toe leads, so left and right feet are not the same foot.
        inward(side) * 0.03 * length * out * Math.max(0, v) ** 2;
      // 0 at the big toe, 1 at the little one.
      const across = (1 - c * inward(side)) / 2;
      const y =
        mid + ((yFront - yBack) / 2) * v - TOE_SLANT * length * out * unit(v) * across ** 1.6;
      const [ax, ay] = runOn(ankle, above, height * s, i);
      const settle = smooth(s / 0.6);
      // The inner ankle bone sits higher and further forward than the outer one.
      const inner = c * inward(side) > 0;
      const bone =
        ANKLE_BONE_MM *
        Math.exp(-(((s - (inner ? 0.17 : 0.24)) / 0.17) ** 2)) *
        Math.exp(-(((v - (inner ? 0.08 : -0.12)) / 0.42) ** 2));
      // Beside the tendon at the back, between it and the ankle bones.
      const hollow =
        TENDON_MM *
        Math.exp(-(((s - 0.16) / 0.2) ** 2)) *
        Math.exp(-(((v + 0.66) / 0.2) ** 2)) *
        smooth(s / 0.1);
      // The hollow under the inner side, between heel and ball.
      const arch = inner ? ARCH_MM * out * Math.exp(-(((v + 0.15) / 0.35) ** 2)) : 0;
      return [mix(ax, x, settle) + c * (bone - hollow - arch), mix(ay, y, settle)];
    });
    return { z: ankle.z - height * s, center: [midX, mid], points };
  });
}

function thighRings(knee: Ring3, below: Ring3, length: number): Ring3[] {
  return Array.from({ length: THIGH_RINGS }, (_, k) => {
    const s = (k + 1) / THIGH_RINGS;
    const swell = 1 + 0.16 * smooth((s - 0.25) / 0.75);
    const cap = KNEECAP_MM * Math.exp(-(((s - 0.22) / 0.16) ** 2));
    const [cx, cy] = knee.center;
    return {
      z: knee.z + THIGH_HEIGHT * length * s,
      center: knee.center,
      points: knee.points.map((_p, i): [number, number] => {
        const [x, y] = runOn(knee, below, THIGH_HEIGHT * length * s, i);
        const forward = (y - cy) / Math.hypot(x - cx, y - cy);
        return [cx + (x - cx) * swell, cy + (y - cy) * swell + cap * Math.max(0, forward) ** 3];
      }),
    };
  });
}

const SHADE_REACH = 2; // vertices to each side
const SHADE_PER_MM = 0.12;
const SHADE_RANGE = [0.72, 1.12] as const;

/** How far each point sits under or over the middle of its neighbors, as a grey. */
function hollows(
  rings: readonly Ring3[],
  from: number,
  normals: Float32Array,
  count: number,
): Float32Array {
  const shade = new Float32Array(count).fill(1);
  const n = rings[0]!.points.length;
  for (let k = from; k < rings.length - SHADE_REACH; k++) {
    for (let i = 0; i < n; i++) {
      const [x, y] = rings[k]!.points[i]!;
      const v = (k * n + i) * 3;
      let sunk = 0;
      for (const step of [-SHADE_REACH, SHADE_REACH]) {
        const beside = rings[k]!.points[(i + step + n) % n]!;
        sunk += (beside[0] - x) * normals[v]! + (beside[1] - y) * normals[v + 1]!;
      }
      // Against how round the whole section is, or every narrow part would look lit.
      const { halfX, front, back } = bounds(rings[k]!);
      const round =
        ((halfX + (front - back) / 2) / 2) * (1 - Math.cos((2 * Math.PI * SHADE_REACH) / n));
      // Only the scanned part, easing in at the ankle and out at the knee.
      const fade = unit((k - from) / 8) * unit((rings.length - SHADE_REACH - k) / 12);
      const grey = 1 - fade * SHADE_PER_MM * (sunk / 2 + round);
      shade[k * n + i] = Math.min(SHADE_RANGE[1], Math.max(SHADE_RANGE[0], grey));
    }
  }
  return shade;
}

/** The measured rings with a foot and a dissolving thigh, as one smooth skin. */
export function wholeLeg(rings: readonly Ring3[], side: LegSide): LegMesh {
  const length = rings[rings.length - 1]!.z;
  const measured = finer(rings);
  const down = footRings(rings[0]!, rings[1]!, length, side);
  const cleat = cleatOn(down);
  const soleMm = down[down.length - 1]!.z - CLEAT_DROP_MM;
  // Only what shows above the boot: the rest would come through its curved bottom.
  const foot = down.slice(0, Math.ceil(IN_BOOT * down.length)).reverse();
  const thigh = thighRings(rings[rings.length - 1]!, rings[rings.length - 2]!, length);
  const all = [...foot, ...measured, ...thigh];
  const mesh = tubeMesh(all);
  const n = all[0]!.points.length;
  const solid = foot.length + measured.length;
  const alpha = new Float32Array(mesh.positions.length / 3).fill(1);
  thigh.forEach((_, k) => {
    const s = (k + 1) / thigh.length;
    alpha.fill(1 - smooth((s - 0.2) / 0.8), (solid + k) * n, (solid + k + 1) * n);
  });
  alpha.fill(0, all.length * n + n + 1); // the cut end
  const shade = hollows([...foot, ...measured], foot.length, mesh.normals, alpha.length);
  return { ...mesh, alpha, shade, cleat, soleMm };
}
