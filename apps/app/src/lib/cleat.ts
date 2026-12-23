import model from './cleatModel.json';
import { smoothNormals, type Ring3, type TriangleMesh } from './legGeometry';

/**
 * The boot on the drawn foot. Cosmetic like the foot itself (legShape.ts): sized from
 * the leg and opened to fit the ankle, and nothing is measured from it. The model is
 * someone else's work under CC BY 4.0, so cleatCredit.ts must stay visible in the app.
 */
export const CLEAT_PARTS = [
  'upper',
  'eyestay',
  'collar',
  'heel',
  'tongue',
  'laces',
  'sole',
  'studs',
] as const;
export type CleatPart = (typeof CLEAT_PARTS)[number];
export type Cleat = Record<CleatPart, TriangleMesh>;

/** Of leg length: how long the boot is, and how far under the ankle its studs end. */
const LENGTH = 0.76;
export const CLEAT_DROP = 0.27;
/** A little wider than modeled: it was drawn for a narrow foot. */
const WIDER = 1.1;

// The model is a left boot: x to the player's right, y from heel (0) to toe (1), z up
// from the studs, in these steps per boot length. `lining` is the inside of its opening:
// how far the wall is from the middle, by height and direction.
const STEPS = 30000;
/** Below the ankle, mm: down to the first the boot gives way to the ankle, and from the
 * second on the foot takes the shape of the boot. */
const GIVES_MM = [14, 50] as const;
/** The boot eases back to its own shape this far out from the skin, mm. */
const EASES_MM = 70;
/** The skin goes this far into the wall once it is out of sight, so no gap can show. */
const TUCK_MM = 2;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (v: number) => {
  const u = Math.min(1, Math.max(0, v));
  return u * u * (3 - 2 * u);
};

function bytes(base64: string): ArrayBuffer {
  const text = atob(base64);
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out.buffer;
}

let decoded: Record<CleatPart, { positions: Int16Array; indices: Uint16Array }> | null = null;

function parts() {
  decoded ??= Object.fromEntries(
    CLEAT_PARTS.map((part) => {
      const { positions, indices } = model.parts[part];
      return [
        part,
        {
          positions: new Int16Array(bytes(positions)),
          indices: new Uint16Array(bytes(indices)),
        },
      ];
    }),
  ) as NonNullable<typeof decoded>;
  return decoded;
}

const TURN = 2 * Math.PI;
const DIRECTIONS = model.lining.directions;
type Point = readonly [number, number];

/** A closed outline as its distance from `middle`, evenly by direction. */
function reaches(points: readonly Point[], middle: Point): number[] {
  const polar = points
    .map(([x, y]) => {
      const [dx, dy] = [x - middle[0], y - middle[1]];
      return [(Math.atan2(dy, dx) + TURN) % TURN, Math.hypot(dx, dy)] as const;
    })
    .sort((a, b) => a[0] - b[0]);
  const first = polar[0]!;
  const last = polar[polar.length - 1]!;
  const round = [
    [last[0] - TURN, last[1]] as const,
    ...polar,
    [first[0] + TURN, first[1]] as const,
  ];
  let k = 0;
  return Array.from({ length: DIRECTIONS }, (_, d) => {
    const a = (TURN * d) / DIRECTIONS;
    while (round[k + 1]![0] < a) k++;
    const [p, q] = [round[k]!, round[k + 1]!];
    return mix(p[1], q[1], (a - p[0]) / (q[0] - p[0] || 1));
  });
}

/** Between rows and between directions. */
function lookUp(rows: ArrayLike<ArrayLike<number>>, row: number, angle: number): number {
  const r = Math.min(rows.length - 1, Math.max(0, row));
  const d = (((angle / TURN) % 1) + 1) * DIRECTIONS;
  const [r0, d0] = [Math.floor(r), Math.floor(d)];
  const across = (k: number) =>
    mix(rows[k]![d0 % DIRECTIONS]!, rows[k]![(d0 + 1) % DIRECTIONS]!, d - d0);
  return mix(across(r0), across(Math.min(rows.length - 1, r0 + 1)), r - r0);
}

export interface Shod {
  cleat: Cleat;
  /** The rings under the ankle, filled out to the inside of the boot. */
  foot: Ring3[];
  /** Height of the studs' ends, mm. */
  soleMm: number;
}

/** Puts the boot on. `foot` is the drawn skin under the ankle and `leg` the skin above it,
 * both lowest first; the boot opens to fit them and the foot fills the boot. */
export function putOnCleat(
  foot: readonly Ring3[],
  leg: readonly Ring3[],
  legMm: number,
  side: 'L' | 'R',
): Shod {
  const mm = LENGTH * legMm;
  const floor = -CLEAT_DROP * legMm;
  const mirror = side === 'L' ? 1 : -1;
  const { lining } = model;
  const outline = leg[0]!.points;
  const halfway = (axis: 0 | 1) => {
    const all = outline.map((p) => p[axis]);
    return (Math.min(...all) + Math.max(...all)) / 2;
  };
  const middle: Point = [halfway(0), halfway(1)];

  const steps = new Int16Array(bytes(lining.reach));
  const wallRows = Array.from({ length: steps.length / DIRECTIONS }, (_, r) =>
    // Directions are the boot's own; a right boot is the left one mirrored.
    Array.from({ length: DIRECTIONS }, (_d, d) => {
      const from = mirror > 0 ? d : (DIRECTIONS * 1.5 - d) % DIRECTIONS;
      const a = (TURN * d) / DIRECTIONS;
      const reach = (steps[r * DIRECTIONS + from]! / STEPS) * mm;
      return reach * Math.hypot(Math.cos(a) * WIDER, Math.sin(a));
    }),
  );
  const wallAt = (z: number, angle: number) =>
    lookUp(wallRows, ((z - floor) / mm - lining.from) / lining.step, angle);

  const top = floor + mm * (lining.from + lining.step * wallRows.length);
  const skins = [...foot, ...leg.filter((r, k) => k === 0 || r.z < top + 20)];
  const skinRows = skins.map((ring) => reaches(ring.points, middle));
  const skinAt = (z: number, angle: number) => {
    const k = skins.findIndex((ring) => ring.z >= z);
    if (k <= 0) return lookUp(skinRows, k === 0 ? 0 : skins.length - 1, angle);
    const below = skins[k - 1]!.z;
    return lookUp(skinRows, k - 1 + (z - below) / (skins[k]!.z - below), angle);
  };
  /** How far the wall moves to meet the skin. */
  const givesAt = (z: number, angle: number) => {
    const give = 1 - smooth((-z - GIVES_MM[0]) / (GIVES_MM[1] - GIVES_MM[0]));
    return give === 0 ? 0 : give * (skinAt(z, angle) - wallAt(z, angle));
  };

  const place = (x: number, y: number, z: number): [number, number, number] => {
    const dx = mirror * (x - lining.middle[0]!) * mm * WIDER;
    const dy = (y - lining.middle[1]!) * mm;
    const up = floor + z * mm;
    const out = Math.hypot(dx, dy) || 1;
    const angle = Math.atan2(dy, dx);
    const past = out - wallAt(up, angle);
    const moved = givesAt(up, angle) * (1 - smooth(past / EASES_MM));
    // Never pulled through the middle, whatever the ankle.
    const k = Math.max(0.2, (out + moved) / out);
    return [middle[0] + dx * k, middle[1] + dy * k, up];
  };

  const filled = foot.map((ring): Ring3 => {
    const tuck = TUCK_MM * smooth(-ring.z / GIVES_MM[0]);
    return {
      ...ring,
      points: ring.points.map(([x, y]): [number, number] => {
        const angle = Math.atan2(y - middle[1], x - middle[0]);
        const reach = wallAt(ring.z, angle) + givesAt(ring.z, angle) + tuck;
        return [middle[0] + Math.cos(angle) * reach, middle[1] + Math.sin(angle) * reach];
      }),
    };
  });

  const drawn = CLEAT_PARTS.map((part) => {
    const source = parts()[part];
    const positions = new Float32Array(source.positions.length);
    for (let v = 0; v < positions.length; v += 3) {
      const at = (i: number) => source.positions[v + i]! / STEPS;
      positions.set(place(at(0), at(1), at(2)), v);
    }
    const indices = source.indices.slice();
    // A mirrored triangle faces the other way until two corners are swapped.
    if (mirror < 0) {
      for (let i = 0; i < indices.length; i += 3) {
        [indices[i + 1], indices[i + 2]] = [indices[i + 2]!, indices[i + 1]!];
      }
    }
    const normals = new Float32Array(positions.length);
    smoothNormals(positions, indices, 0, indices.length / 3, normals);
    return [part, { positions, normals, indices }] as const;
  });
  return { cleat: Object.fromEntries(drawn) as Cleat, foot: filled, soleMm: floor };
}
