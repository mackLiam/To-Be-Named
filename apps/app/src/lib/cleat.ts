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

// The model is a left boot: x to the player's right, y from heel (0) to toe (1), z up
// from the studs, in these steps per boot length.
const STEPS = 30000;
/** The inside of its opening, in boot lengths. */
const OPENING = { middle: 0.006, half: 0.08, back: 0.065, front: 0.33 };
/** Where the boot starts and finishes giving way to the ankle, up from the studs. */
const GIVES = [0.13, 0.32] as const;
/** Room left around the skin, mm. */
const ROOM = { sides: 3, back: 1, front: 1 };
/** Under this the foot runs forward into the boot and is no longer an ankle. */
const LOWEST_ANKLE_MM = -12;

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

interface Girth {
  z: number;
  middle: number;
  half: number;
  back: number;
  front: number;
}

function girth({ z, points }: Ring3): Girth {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const [lo, hi] = [Math.min(...xs), Math.max(...xs)];
  return {
    z,
    middle: (lo + hi) / 2,
    half: (hi - lo) / 2,
    back: Math.min(...ys),
    front: Math.max(...ys),
  };
}

/** Around an ankle given as rings, lowest first, that reach past the boot's tongue. */
export function cleatOn(rings: readonly Ring3[], legMm: number, side: 'L' | 'R'): Cleat {
  const girths = rings.map(girth);
  const ankleAt = (z: number): Girth => {
    const k = girths.findIndex((g) => g.z >= z);
    if (k <= 0) return k === 0 ? girths[0]! : girths[girths.length - 1]!;
    const [a, b] = [girths[k - 1]!, girths[k]!];
    const t = (z - a.z) / (b.z - a.z);
    const mix = (key: keyof Girth) => a[key] + (b[key] - a[key]) * t;
    return {
      z,
      middle: mix('middle'),
      half: mix('half'),
      back: mix('back'),
      front: mix('front'),
    };
  };
  const mm = LENGTH * legMm;
  const floor = -CLEAT_DROP * legMm;
  const mirror = side === 'L' ? 1 : -1;
  const ankle = ankleAt(0);
  const heel = ankle.back - ROOM.back - OPENING.back * mm;

  const place = (x: number, y: number, z: number): [number, number, number] => {
    const up = floor + z * mm;
    const around = ankleAt(Math.max(up, LOWEST_ANKLE_MM));
    const give = smooth((z - GIVES[0]) / (GIVES[1] - GIVES[0]));
    // All of it around the ankle, then easing off toward the toes.
    const near = give * (1 - smooth((y - OPENING.front) / 0.3));
    const wide = (around.half + ROOM.sides) / (OPENING.half * mm);
    // The back of an ankle is narrow, so the heel cup gives least.
    const cup = 0.4 + 0.6 * smooth(y / 0.2);
    const spread = smooth(z / GIVES[1]) * (1 - smooth((y - OPENING.front) / 0.3)) * cup;
    const across = (x - OPENING.middle) * mm * (1 + (wide - 1) * spread);
    const back = around.back - ROOM.back - (heel + OPENING.back * mm);
    const front = Math.max(around.front, ankle.front) + ROOM.front - (heel + OPENING.front * mm);
    const t = Math.min(1, Math.max(0, (y - OPENING.back) / (OPENING.front - OPENING.back)));
    return [
      ankle.middle + (around.middle - ankle.middle) * near + mirror * across,
      heel + y * mm + near * (back + (front - back) * t),
      up,
    ];
  };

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
  return Object.fromEntries(drawn) as Cleat;
}
