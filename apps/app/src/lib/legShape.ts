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
  /** Height of the sole in the leg frame, mm (negative: below the ankle). */
  soleMm: number;
}

const FOOT_HEIGHT = 0.24; // of leg length, like every size below
const FOOT_LENGTH = 0.72;
const FOOT_WIDTH = 0.27;
const FOOT_RINGS = 32;
const HEEL_MM = 13;
const ANKLE_BONE_MM = 5;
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

/** Level slices from just below the ankle to the sole, highest first. */
function footRings(ankle: Ring3, length: number, side: LegSide): Ring3[] {
  const { midX, halfX, back, front } = bounds(ankle);
  const n = ankle.points.length;
  const height = FOOT_HEIGHT * length;
  const toe = back + FOOT_LENGTH * length;
  return Array.from({ length: FOOT_RINGS }, (_, k) => {
    const s = (k + 1) / FOOT_RINGS;
    // The instep leaves the shin without a corner and reaches the toes near the floor.
    const out = unit(s / 0.7) ** 1.8;
    const edge = unit((s - 0.82) / 0.18);
    const inset = SOLE_EDGE_MM * (1 - Math.sqrt(1 - edge ** 2));
    const yBack = back - HEEL_MM * smooth(s / 0.75) + inset;
    const yFront = mix(front, toe, out) - inset;
    const half = mix(halfX, (FOOT_WIDTH * length) / 2, smooth(out)) - inset;
    const mid = (yBack + yFront) / 2;
    const points = Array.from({ length: n }, (_unused, i): [number, number] => {
      const a = (2 * Math.PI * i) / n;
      const v = Math.sin(a);
      const c = Math.cos(a);
      const heelToBall = mix(1, 0.72 + 0.28 * smooth((v + 0.9) / 1.2), out);
      const x =
        midX +
        half * heelToBall * Math.sign(c) * Math.abs(c) ** mix(1, 0.78, out) +
        // The big toe leads, so left and right feet are not the same foot.
        inward(side) * 0.03 * length * out * Math.max(0, v) ** 2;
      const y = mid + ((yFront - yBack) / 2) * v;
      const [ax, ay] = ankle.points[i]!;
      const settle = smooth(s / 0.6);
      // The inner ankle bone sits higher and further forward than the outer one.
      const inner = c * inward(side) > 0;
      const bone =
        ANKLE_BONE_MM *
        Math.exp(-(((s - (inner ? 0.2 : 0.27)) / 0.13) ** 2)) *
        Math.exp(-(((v - (inner ? 0.1 : -0.1)) / 0.4) ** 2));
      return [mix(ax, x, settle) + Math.sign(c) * bone, mix(ay, y, settle)];
    });
    return { z: ankle.z - height * s, center: [midX, mid], points };
  });
}

function thighRings(knee: Ring3, length: number): Ring3[] {
  return Array.from({ length: THIGH_RINGS }, (_, k) => {
    const s = (k + 1) / THIGH_RINGS;
    const swell = 1 + 0.16 * smooth((s - 0.25) / 0.75);
    const cap = KNEECAP_MM * Math.exp(-(((s - 0.22) / 0.16) ** 2));
    const [cx, cy] = knee.center;
    return {
      z: knee.z + THIGH_HEIGHT * length * s,
      center: knee.center,
      points: knee.points.map(([x, y]): [number, number] => {
        const forward = (y - cy) / Math.hypot(x - cx, y - cy);
        return [cx + (x - cx) * swell, cy + (y - cy) * swell + cap * Math.max(0, forward) ** 3];
      }),
    };
  });
}

/** The measured rings with a foot and a dissolving thigh, as one smooth skin. */
export function wholeLeg(rings: readonly Ring3[], side: LegSide): LegMesh {
  const length = rings[rings.length - 1]!.z;
  const foot = footRings(rings[0]!, length, side).reverse();
  const thigh = thighRings(rings[rings.length - 1]!, length);
  const all = [...foot, ...rings, ...thigh];
  const mesh = tubeMesh(all);
  const n = all[0]!.points.length;
  const solid = foot.length + rings.length;
  const alpha = new Float32Array(mesh.positions.length / 3).fill(1);
  thigh.forEach((_, k) => {
    const s = (k + 1) / thigh.length;
    alpha.fill(1 - smooth((s - 0.2) / 0.8), (solid + k) * n, (solid + k + 1) * n);
  });
  alpha.fill(0, all.length * n + n + 1); // the cut end
  return { ...mesh, alpha, soleMm: foot[0]!.z };
}
