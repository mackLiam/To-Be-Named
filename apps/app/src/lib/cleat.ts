import { smoothNormals, tubeMesh, type Ring3, type TriangleMesh } from './legGeometry';

/**
 * The boot on the drawn foot. Cosmetic like the foot itself (legShape.ts): it is built
 * around those rings, so it always fits, and nothing is measured from it.
 */
export interface Cleat {
  upper: TriangleMesh;
  /** Sole plate, studs and laces. */
  trim: TriangleMesh;
}

const UPPER_MM = 4;
const COLLAR = 0.3; // share of the way from the ankle to the floor
const SOLE_RIM_MM = 5.5;
const SOLE_TOP_MM = 8;
const SOLE_BOTTOM_MM = -4;
const STUD_MM = 10;
const STUD_POINTS = 12;
const LACE_MM = UPPER_MM + 1.4;
const LACES = [0.4, 0.46, 0.52, 0.58];
/** Along the sole from the heel, and across it from the middle to the edge. */
const STUDS: readonly (readonly [number, number])[] = [
  [0.1, 0.55],
  [0.1, -0.55],
  [0.24, 0.6],
  [0.24, -0.6],
  [0.58, 0.66],
  [0.58, -0.66],
  [0.72, 0.68],
  [0.72, -0.68],
  [0.86, 0.5],
  [0.86, -0.5],
];

/** How far under the foot the studs reach. */
export const CLEAT_DROP_MM = STUD_MM - SOLE_BOTTOM_MM;

/** The ring moved outward along its own outline. Points run counterclockwise. */
function grown(ring: Ring3, mm: number, z = ring.z): Ring3 {
  const n = ring.points.length;
  return {
    z,
    center: ring.center,
    points: ring.points.map(([x, y], i): [number, number] => {
      const [ax, ay] = ring.points[(i + n - 1) % n]!;
      const [bx, by] = ring.points[(i + 1) % n]!;
      const long = Math.hypot(bx - ax, by - ay) || 1;
      return [x + ((by - ay) / long) * mm, y - ((bx - ax) / long) * mm];
    }),
  };
}

function stud(x: number, y: number, top: number): TriangleMesh {
  const rings = [
    [-STUD_MM, 3.6],
    [-STUD_MM + 1.5, 4.6],
    [0, 6.5],
  ].map(([z, radius]): Ring3 => ({
    z: top + z!,
    center: [x, y],
    points: Array.from({ length: STUD_POINTS }, (_, i): [number, number] => {
      const a = (2 * Math.PI * i) / STUD_POINTS;
      return [x + radius! * Math.cos(a), y + radius! * Math.sin(a)];
    }),
  }));
  return tubeMesh(rings);
}

/** One lace: a strip over the instep, from ring `low` up to ring `high`. */
function lace(low: Ring3, high: Ring3): TriangleMesh {
  const front = low.points.length / 4;
  const across = Array.from({ length: 7 }, (_, i) => front - 3 + i);
  const positions = new Float32Array(
    [low, high].flatMap((ring) => {
      const { points, z } = grown(ring, LACE_MM);
      return across.flatMap((i) => [...points[i]!, z]);
    }),
  );
  const w = across.length;
  const indices = new Uint16Array(
    across.slice(1).flatMap((_, i) => [i, i + 1, w + i + 1, i, w + i + 1, w + i]),
  );
  const normals = new Float32Array(positions.length);
  smoothNormals(positions, indices, 0, indices.length / 3, normals);
  return { positions, normals, indices };
}

function merged(meshes: readonly TriangleMesh[]): TriangleMesh {
  const size = (key: keyof TriangleMesh) => meshes.reduce((sum, m) => sum + m[key].length, 0);
  const positions = new Float32Array(size('positions'));
  const normals = new Float32Array(size('normals'));
  const indices = new Uint16Array(size('indices'));
  let [vertex, corner] = [0, 0];
  for (const m of meshes) {
    positions.set(m.positions, vertex * 3);
    normals.set(m.normals, vertex * 3);
    m.indices.forEach((v, i) => (indices[corner + i] = v + vertex));
    vertex += m.positions.length / 3;
    corner += m.indices.length;
  }
  return { positions, normals, indices };
}

/** Around the drawn foot, given highest ring first. */
export function cleatOn(foot: readonly Ring3[]): Cleat {
  const at = (s: number) => Math.min(foot.length - 1, Math.round(s * foot.length) - 1);
  const floor = foot[foot.length - 1]!.z;
  const body = foot.slice(at(COLLAR));
  // The collar rolls in to the skin, so there is no gap to look into.
  const upper = tubeMesh(
    body
      .map((ring, k) => grown(ring, k === 0 ? -1 : k === 1 ? UPPER_MM * 0.7 : UPPER_MM))
      .reverse(),
  );

  const outline = foot[at(0.82)]!;
  const sole = tubeMesh([
    grown(outline, SOLE_RIM_MM - 2, floor + SOLE_BOTTOM_MM),
    grown(outline, SOLE_RIM_MM, floor + SOLE_BOTTOM_MM + 2),
    grown(outline, SOLE_RIM_MM, floor + SOLE_TOP_MM - 1.5),
    grown(outline, UPPER_MM - 1, floor + SOLE_TOP_MM),
  ]);
  const ys = outline.points.map(([, y]) => y);
  const [heel, toe] = [Math.min(...ys), Math.max(...ys)];
  const studs = STUDS.map(([along, across]) => {
    const y = heel + (toe - heel) * along;
    const near = outline.points.filter(([, py]) => Math.abs(py - y) < (toe - heel) * 0.08);
    const xs = (near.length > 1 ? near : outline.points).map(([x]) => x);
    const [lo, hi] = [Math.min(...xs), Math.max(...xs)];
    return stud((lo + hi) / 2 + (across * (hi - lo)) / 2, y, floor + SOLE_BOTTOM_MM);
  });
  const laces = LACES.map((s) => lace(foot[at(s) + 1]!, foot[at(s)]!));
  return { upper, trim: merged([sole, ...studs, ...laces]) };
}
