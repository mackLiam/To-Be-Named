import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { readGuardDesign, type DesignMesh } from '../src/guardDesign';

// Drawn by scripts/oval-designs.mjs.
const design = (name: string) =>
  readGuardDesign(
    JSON.parse(readFileSync(new URL(`../guard-designs/${name}.json`, import.meta.url), 'utf8')),
  )!;

/** Every edge is walked once each way by the two faces that share it. */
function isClosed({ indices }: DesignMesh): boolean {
  const edges = new Map<string, number>();
  for (let i = 0; i < indices.length; i += 3) {
    const face = [indices[i]!, indices[i + 1]!, indices[i + 2]!];
    face.forEach((a, k) => {
      const b = face[(k + 1) % 3]!;
      const key = a < b ? `${a} ${b}` : `${b} ${a}`;
      edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
    });
  }
  return [...edges.values()].every((sum) => sum === 0);
}

const points = ({ uvh }: DesignMesh) =>
  Array.from({ length: uvh.length / 3 }, (_, i) => [uvh[i * 3]!, uvh[i * 3 + 1]!, uvh[i * 3 + 2]!]);

describe.each(['oval', 'ridge', 'drop'])('the %s guard', (name) => {
  const [shell, foam] = design(name) as [DesignMesh, DesignMesh];

  it('is a shell over foam, both solid', () => {
    expect([shell.id, foam.id]).toEqual(['shell', 'foam']);
    expect(isClosed(shell) && isClosed(foam)).toBe(true);
  });

  it('stays inside the space a guard may cover, with no corners', () => {
    for (const [u, v] of [...points(shell), ...points(foam)] as [number, number][]) {
      expect(Math.abs(u)).toBeLessThanOrEqual(1.001);
      expect(v).toBeGreaterThanOrEqual(-0.001);
      expect(v).toBeLessThanOrEqual(1.001);
      if (Math.abs(v - 0.5) > 0.45) expect(Math.abs(u)).toBeLessThan(0.75);
    }
  });

  it('is thickest on the shin bone, and never thin', () => {
    const top = points(shell).filter((_, i) => i <= 88 * 22);
    const height = (keep: (u: number, v: number) => boolean) =>
      Math.max(...top.filter(([u, v]) => keep(u!, v!)).map((p) => p[2]!));
    const front = height((u, v) => Math.abs(u) < 0.1 && Math.abs(v - 0.5) < 0.1);
    expect(front).toBeGreaterThan(height((u) => Math.abs(u) > 0.8) + 1);
    // Above 1 mm of room and 3 mm of foam.
    expect(Math.min(...top.map((p) => p[2]!))).toBeGreaterThan(6);
  });
});
