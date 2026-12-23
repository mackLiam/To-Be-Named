import { smoothNormals, tubeMesh, type Ring3, type TriangleMesh } from './legGeometry';

/**
 * The boot on the drawn foot. Cosmetic like the foot itself (legShape.ts): it is built
 * around those rings, so it always fits, and nothing is measured from it.
 */
export interface Cleat {
  /** With its laces. */
  upper: TriangleMesh;
  tongue: TriangleMesh;
  /** Sole plate, studs and the flash on each side. */
  trim: TriangleMesh;
}

const UPPER_MM = 4;
// The opening, as a share of the way from the ankle to the floor: up at the heel and the
// tongue, and down under the ankle bones. A level one looks like a sock.
const COLLAR_TONGUE = 0.12;
const COLLAR_HEEL = 0.1;
const COLLAR_SIDES = 0.48;
/** Thickness row by row from the opening down: tucked in to the skin, then padded. */
const PADDING_MM = [-4, 0, 2.5, 4, 4.5, 4.5];
/** The upper's own rows, from the floor to the opening, come first in its mesh. */
export const UPPER_ROWS = 34;
/** The plate wraps a little way up the sides, over the upper. */
const PLATE_MM = UPPER_MM + 1;
const PLATE_ROWS = [0.99, 0.96, 0.92, 0.88];
const SOLE_BOTTOM_MM = -3;
const STUD_MM = 13;
const STUD_POINTS = 12;
const LACE_MM = 1.8;
const LACE_RADIUS_MM = 1.5;
/** Rows of eyelets down the instep, and how far each side of the middle. */
const EYELETS = [0.25, 0.32, 0.39, 0.46, 0.53];
const EYELET_TURN = 2.1;
/** Along the sole from the heel, and across it from the middle to the edge. */
const STUDS: readonly (readonly [number, number])[] = [
  [0.09, 0.5],
  [0.09, -0.5],
  [0.24, 0.62],
  [0.24, -0.62],
  [0.56, 0.72],
  [0.56, -0.72],
  [0.72, 0.74],
  [0.72, -0.74],
  [0.89, 0.5],
  [0.89, -0.5],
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

/** Drawn in toward the line down the middle of the foot. */
function narrowed(ring: Ring3, part: number): Ring3 {
  const n = ring.points.length;
  return {
    ...ring,
    points: ring.points.map(([x, y], i): [number, number] => {
      const [ox, oy] = ring.points[(n / 2 - i + n) % n]!;
      const [mx, my] = [(x + ox) / 2, (y + oy) / 2];
      return [mx + (x - mx) * part, my + (y - my) * part];
    }),
  };
}

function stud(x: number, y: number, top: number): TriangleMesh {
  const rings = [
    [-STUD_MM, 3.2],
    [-STUD_MM + 1.2, 4.2],
    [-STUD_MM * 0.4, 5.8],
    [-1.5, 8],
    [1.5, 12],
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

type Point = readonly [number, number, number];

const minus = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Point, b: Point): Point => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const along = (a: Point, n: Point, mm: number): Point => {
  const long = Math.hypot(...n) || 1;
  return [a[0] + (n[0] / long) * mm, a[1] + (n[1] / long) * mm, a[2] + (n[2] / long) * mm];
};

/** A place on the upper: `turn` in ring points (a quarter round is the front), `s` down
 * from the ankle, `mm` off the surface. */
type Surface = (turn: number, s: number, mm: number) => Point;

function surfaceOf(foot: readonly Ring3[]): Surface {
  const skins = foot.map((ring) => grown(ring, UPPER_MM));
  const n = foot[0]!.points.length;
  const at = (turn: number, s: number): Point => {
    const k = Math.min(foot.length - 1.001, Math.max(0, s * foot.length - 1));
    const [row, down] = [Math.floor(k), k % 1];
    const i = Math.floor(turn);
    const corner = (r: number, c: number): Point => {
      const ring = skins[r]!;
      return [...ring.points[(c + n) % n]!, ring.z];
    };
    const blend = (a: Point, b: Point, t: number) =>
      along(a, minus(b, a), Math.hypot(...minus(b, a)) * t);
    return blend(
      blend(corner(row, i), corner(row, i + 1), turn - i),
      blend(corner(row + 1, i), corner(row + 1, i + 1), turn - i),
      down,
    );
  };
  return (turn, s, mm) => {
    const right = minus(at(turn + 0.5, s), at(turn - 0.5, s));
    const up = minus(at(turn, s - 0.04), at(turn, s + 0.04));
    return along(at(turn, s), cross(right, up), mm);
  };
}

function solid(positions: readonly Point[], indices: readonly number[]): TriangleMesh {
  const mesh = {
    positions: new Float32Array(positions.flat()),
    indices: new Uint16Array(indices),
    normals: new Float32Array(positions.length * 3),
  };
  smoothNormals(mesh.positions, mesh.indices, 0, indices.length / 3, mesh.normals);
  return mesh;
}

/** Two triangles per cell of a grid stored row by row. */
function cells(rows: number, columns: number, wrap: boolean): number[] {
  const out: number[] = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < columns - (wrap ? 0 : 1); c++) {
      const [a, b] = [r * columns + c, r * columns + ((c + 1) % columns)];
      out.push(a, b, b + columns, a, b + columns, a + columns);
    }
  }
  return out;
}

const CORD_SIDES = 6;

/** A round lace through these points. */
function cord(path: readonly Point[], radius: number, out: Point): TriangleMesh {
  const points = path.flatMap((p, k) => {
    const ahead = minus(path[Math.min(k + 1, path.length - 1)]!, path[Math.max(k - 1, 0)]!);
    const side = cross(ahead, out);
    const over = cross(side, ahead);
    return Array.from({ length: CORD_SIDES }, (_, i) => {
      const a = (2 * Math.PI * i) / CORD_SIDES;
      return along(along(p, side, radius * Math.cos(a)), over, radius * Math.sin(a));
    });
  });
  // Side, over and ahead are right-handed the other way round, so the grid is flipped.
  const grid = cells(path.length, CORD_SIDES, true);
  return solid(points, grid.reverse());
}

/** A piece sewn on: thick in the middle and tucked in at its edges. */
function patch(
  surface: Surface,
  turns: readonly [number, number],
  span: (across: number) => readonly [number, number],
  mm: number,
): TriangleMesh {
  const [rows, columns] = [14, 13];
  const points: Point[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const [u, v] = [c / (columns - 1), 1 - r / (rows - 1)];
      const [top, bottom] = span(2 * u - 1);
      const edge = r === 0 || c === 0 || r === rows - 1 || c === columns - 1;
      const turn = turns[0] + (turns[1] - turns[0]) * u;
      points.push(surface(turn, top + (bottom - top) * v, edge ? -1.5 : mm));
    }
  }
  return solid(points, cells(rows, columns, false));
}

/** Crossed laces, tied in a bow at the top. */
function lacing(surface: Surface, front: number): TriangleMesh[] {
  const out = minus(surface(front, 0.4, 10), surface(front, 0.4, 0));
  const run = (from: readonly [number, number], to: readonly [number, number], lift: number) =>
    cord(
      Array.from({ length: 9 }, (_, i) => {
        const t = i / 8;
        const mm = LACE_MM + lift * Math.sin(Math.PI * t);
        return surface(
          front + from[0] + (to[0] - from[0]) * t,
          from[1] + (to[1] - from[1]) * t,
          mm,
        );
      }),
      LACE_RADIUS_MM,
      out,
    );
  const last = EYELETS.length - 1;
  const crossed = EYELETS.slice(0, last).flatMap((s, i) => [
    run([-EYELET_TURN, s], [EYELET_TURN, EYELETS[i + 1]!], 1),
    run([EYELET_TURN, s], [-EYELET_TURN, EYELETS[i + 1]!], 3.4),
  ]);
  const bar = run([-EYELET_TURN, EYELETS[last]!], [EYELET_TURN, EYELETS[last]!], 0.5);
  const knot = EYELETS[0]!;
  const bow = [-1, 1].flatMap((side) => [
    cord(
      Array.from({ length: 15 }, (_, i) => {
        const a = (Math.PI * 2 * i) / 14;
        const reach = (1 - Math.cos(a)) / 2;
        return surface(
          front + side * (0.2 + 3.1 * reach),
          knot + 0.07 * reach + 0.055 * Math.sin(a) * reach ** 0.5,
          LACE_MM + 2.5 + 3 * Math.sin(Math.PI * reach),
        );
      }),
      LACE_RADIUS_MM,
      out,
    ),
    run([side * 0.2, knot], [side * 2.2, knot + 0.2], 3),
  ]);
  return [...crossed, bar, ...bow];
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

/** The upper: the foot's own surface moved out, from the curved opening to the floor. */
function shaft(foot: readonly Ring3[]): TriangleMesh {
  const n = foot[0]!.points.length;
  const rows = Array.from({ length: UPPER_ROWS }, (_, row) => {
    const skins = foot.map((ring) => grown(ring, PADDING_MM[row] ?? UPPER_MM));
    return Array.from({ length: n }, (_p, i): [number, number, number] => {
      // Lowest under the ankle bone, behind the middle of the foot, and closed well
      // before the toes.
      const forward = Math.sin((2 * Math.PI * i) / n);
      const sideways = Math.exp(-(((forward + 0.35) / (forward > -0.35 ? 0.66 : 0.4)) ** 2));
      const end = i < n / 2 ? COLLAR_TONGUE : COLLAR_HEEL;
      const top = end + (COLLAR_SIDES - end) * sideways;
      // Closer together at the top, where the padding rolls over.
      const s = top + (1 - top) * (row / (UPPER_ROWS - 1)) ** 1.4;
      const k = Math.min(foot.length - 1, Math.max(0, s * foot.length - 1));
      const [above, below] = [skins[Math.floor(k)]!, skins[Math.ceil(k)]!];
      const part = k - Math.floor(k);
      const [ax, ay] = above.points[i]!;
      const [bx, by] = below.points[i]!;
      return [ax + (bx - ax) * part, ay + (by - ay) * part, above.z + (below.z - above.z) * part];
    });
  }).reverse();
  const mesh = tubeMesh(
    rows.map((row, k) => ({
      z: k,
      center: foot[0]!.center,
      points: row.map(([x, y]): [number, number] => [x, y]),
    })),
  );
  // tubeMesh stacks level rings; these are not level, so the heights go in after.
  rows.flat().forEach(([, , z], v) => (mesh.positions[v * 3 + 2] = z));
  mesh.normals.fill(0);
  const sides = (rows.length - 1) * n * 6;
  smoothNormals(mesh.positions, mesh.indices, 0, sides / 3, mesh.normals);
  // Open at both ends: flat lids would show in the curved opening and through the arch.
  const used = rows.length * n * 3;
  return {
    positions: mesh.positions.slice(0, used),
    normals: mesh.normals.slice(0, used),
    indices: mesh.indices.slice(0, sides),
  };
}

const ARCH_LIFT_MM = 7;
const TOE_LIFT_MM = 9;
const HEEL_LIFT_MM = 4;

/** How far the bottom rises off the ground, from the heel (0) to the toe (1); `low` is 1
 * at the ground and 0 at the ankle. The toe rises whole, or it would be squeezed flat. */
function rise(l: number, low: number): number {
  const toe = Math.max(0, (l - 0.7) / 0.3) ** 2;
  const heel = Math.max(0, (0.08 - l) / 0.08) ** 2;
  const arch = Math.exp(-(((l - 0.42) / 0.11) ** 2));
  return TOE_LIFT_MM * toe + (HEEL_LIFT_MM * heel + ARCH_LIFT_MM * arch) * low;
}

/** Curves a part along with the bottom, fading out toward the ankle. */
function bent(mesh: TriangleMesh, floor: number, top: number, heel: number, toe: number) {
  for (let v = 0; v < mesh.positions.length; v += 3) {
    const l = (mesh.positions[v + 1]! - heel) / (toe - heel);
    const up = Math.min(1, Math.max(0, (mesh.positions[v + 2]! - floor) / (top - floor) / 0.6));
    mesh.positions[v + 2]! += rise(l, (1 - up) ** 2);
  }
  return mesh;
}

/** Around the drawn foot, given highest ring first. */
export function cleatOn(foot: readonly Ring3[]): Cleat {
  const at = (s: number) => Math.min(foot.length - 1, Math.round(s * foot.length) - 1);
  const floor = foot[foot.length - 1]!.z;
  const upper = shaft(foot);

  const outline = grown(foot[foot.length - 1]!, PLATE_MM);
  const bottom = grown(outline, -1.5, floor + SOLE_BOTTOM_MM);
  const edge = PLATE_ROWS.map((s) => grown(foot[at(s)]!, PLATE_MM));
  const sole = tubeMesh([
    // Closed in strips from side to side, so the underside can follow the arch.
    ...[0.02, 0.35, 0.7].map((part) => narrowed(bottom, part)),
    bottom,
    ...edge,
    grown(
      foot[at(PLATE_ROWS[PLATE_ROWS.length - 1]!)]!,
      UPPER_MM - 2,
      edge[edge.length - 1]!.z + 0.6,
    ),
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
  const surface = surfaceOf(foot);
  const front = foot[0]!.points.length / 4;
  // Stands up out of the opening.
  const tongue = patch(
    surface,
    [front - 1.9, front + 1.9],
    (u) => [0.06 + 0.03 * u * u, 0.58],
    1.2,
  );
  // A wedge on each side, from the laces back and down to the sole.
  const wedge = (u: number): [number, number] => [0.86 - 0.44 * u, 0.93 - 0.33 * u];
  const flashes = [
    patch(surface, [-3, front - 5.5], (u) => wedge((u + 1) / 2), 0.7),
    patch(surface, [front + 5.5, 2 * front + 3], (u) => wedge((1 - u) / 2), 0.7),
  ];
  const shaped = (mesh: TriangleMesh) => bent(mesh, floor, foot[0]!.z, heel, toe);
  return {
    upper: shaped(merged([upper, ...lacing(surface, front)])),
    tongue: shaped(tongue),
    trim: shaped(merged([sole, ...studs, ...flashes])),
  };
}
