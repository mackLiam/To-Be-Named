import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  encodeGuardDesign,
  MAX_DESIGN_BYTES,
  MAX_DESIGN_PARTS,
  readGuardDesign,
  type DesignMesh,
} from '../src/guardDesign';
import {
  buildGuardDesign,
  GuardDesignError,
  parseStl,
  splitLongEdges,
  type Triangles,
} from '../src/guardDesignBuild';

const mesh: DesignMesh = {
  id: 'shell',
  name: 'Shell',
  uvh: Float32Array.from([-1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 0.5, 5.25]),
  indices: Uint16Array.from([0, 1, 2, 0, 3, 1, 1, 3, 2, 2, 3, 0]),
};

describe('guard design format', () => {
  it('survives being stored as JSON', () => {
    const [back] = readGuardDesign(JSON.parse(JSON.stringify(encodeGuardDesign([mesh]))))!;
    expect(back).toMatchObject({ id: 'shell', name: 'Shell' });
    expect([...back!.indices]).toEqual([...mesh.indices]);
    back!.uvh.forEach((value, i) => expect(value).toBeCloseTo(mesh.uvh[i]!, 3));
  });

  it('refuses anything malformed', () => {
    const good = encodeGuardDesign([mesh]);
    const part = good.parts[0]!;
    const withPart = (patch: object) => ({ ...good, parts: [{ ...part, ...patch }] });
    const bad: unknown[] = [
      null,
      'design',
      [],
      { ...good, format: 'forms.leg-model' },
      { ...good, version: 2 },
      { ...good, parts: [] },
      { ...good, parts: [part, part] },
      {
        ...good,
        parts: Array.from({ length: MAX_DESIGN_PARTS + 1 }, (_, i) => ({ ...part, id: `p${i}` })),
      },
      withPart({ id: 'Not An Id' }),
      withPart({ name: ' ' }),
      withPart({ vertices: 'AAA' }),
      withPart({ vertices: '!!!!' }),
      withPart({ vertices: 'AAAA' }),
      withPart({ vertices: 7 }),
      withPart({ indices: '' }),
      withPart({ indices: part.indices.slice(0, 4) }),
      // Corner 65535 of a four-point mesh.
      withPart({ indices: '////////' }),
    ];
    for (const value of bad) expect(readGuardDesign(value)).toBeNull();
  });

  const folder = fileURLToPath(new URL('../guard-designs/', import.meta.url));
  it.each(readdirSync(folder))('reads the bundled %s', (file) => {
    const text = readFileSync(folder + file, 'utf8');
    expect(text.length).toBeLessThan(MAX_DESIGN_BYTES);
    for (const { uvh } of readGuardDesign(JSON.parse(text))!) {
      const heights = uvh.filter((_, i) => i % 3 === 2);
      expect(Math.min(...heights)).toBeGreaterThan(0.9);
      expect(Math.max(...heights)).toBeLessThan(20);
    }
  });
});

type P = readonly [number, number, number];

function stl(triangles: readonly (readonly [P, P, P])[]): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(84 + triangles.length * 50));
  view.setUint32(80, triangles.length, true);
  triangles.forEach((corners, t) =>
    corners.flat().forEach((v, i) => view.setFloat32(84 + t * 50 + 12 + i * 4, v, true)),
  );
  return view.buffer;
}

/** A closed box, as laid down in Onshape: across, along, forward. */
function box(lo: P, hi: P): [P, P, P][] {
  const at = (i: number): P => [
    i & 1 ? hi[0] : lo[0],
    i & 2 ? hi[1] : lo[1],
    i & 4 ? hi[2] : lo[2],
  ];
  const faces = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ] as const;
  return faces.flatMap(([a, b, c, d]): [P, P, P][] => [
    [at(a), at(b), at(c)],
    [at(a), at(c), at(d)],
  ]);
}

const guard = box([-30, 0, 2], [30, 180, 6]);
const keepAll = ({ indices }: Triangles) => indices;
const shell = (triangles: [P, P, P][]) => ({ id: 'shell', name: 'Shell', stl: stl(triangles) });

describe('buildGuardDesign', () => {
  const column = (part: DesignMesh, k: number) => part.uvh.filter((_, i) => i % 3 === k);

  it('spans the length, sits just off the skin and knows inner from outer', () => {
    const [part] = readGuardDesign(buildGuardDesign([shell(guard)], keepAll))!;
    expect(Math.min(...column(part!, 1))).toBeCloseTo(0, 3);
    expect(Math.max(...column(part!, 1))).toBeCloseTo(1, 3);
    expect(Math.min(...column(part!, 2))).toBeCloseTo(1, 2);
    expect(Math.min(...column(part!, 0))).toBeLessThan(-0.5);
    expect(Math.max(...column(part!, 0))).toBeGreaterThan(0.5);
  });

  it('gives the same guard whether the model lies down or stands up to print', () => {
    const standing = guard.map(
      (t) => t.map(([x, along, front]) => [x, -front, along] as const) as unknown as [P, P, P],
    );
    expect(buildGuardDesign([shell(standing)], keepAll)).toEqual(
      buildGuardDesign([shell(guard)], keepAll),
    );
  });

  it('keeps parts where they are to each other, and closes a pulled-apart model', () => {
    const outer = { ...shell(box([-30, 0, 9], [30, 180, 11])), id: 'outer' };
    const lift = (dropMm: number) => {
      const [, o] = readGuardDesign(
        buildGuardDesign([shell(guard), { ...outer, dropMm }], keepAll),
      )!;
      return Math.max(...column(o!, 2));
    };
    expect(lift(0) - lift(3)).toBeCloseTo(3, 2);
  });

  it('says what to do about a file it cannot use', () => {
    const inches = guard.map((t) => t.map((p) => p.map((v) => v / 25.4)) as unknown as [P, P, P]);
    expect(() => buildGuardDesign([], keepAll)).toThrow(GuardDesignError);
    expect(() => buildGuardDesign([shell(inches)], keepAll)).toThrow(/millimeters/);
    for (const broken of [new ArrayBuffer(0), new ArrayBuffer(200), stl(guard).slice(0, -1)]) {
      expect(() => parseStl(broken)).toThrow(/STL/);
    }
    expect(() =>
      parseStl(
        stl([
          [
            [0, 0, NaN],
            [1, 0, 0],
            [0, 1, 0],
          ],
        ]),
      ),
    ).toThrow(/damaged/);
  });
});

describe('splitLongEdges', () => {
  it('shortens every edge without moving or opening the surface', () => {
    const whole = parseStl(stl(guard));
    const { positions, indices } = splitLongEdges(whole, 14);
    const edges = new Map<string, number>();
    for (let i = 0; i < indices.length; i += 3) {
      for (const k of [0, 1, 2]) {
        const [a, b] = [indices[i + k]!, indices[i + ((k + 1) % 3)]!];
        const [p, q] = [positions.slice(a * 3, a * 3 + 3), positions.slice(b * 3, b * 3 + 3)];
        expect(Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!)).toBeLessThanOrEqual(14);
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
      }
    }
    // Every edge is walked once each way: closed, and still facing outward.
    expect([...edges.values()].every((n) => n === 0)).toBe(true);
  });
});
