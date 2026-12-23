// STL parts to a guard design file, the same conversion the admin page runs.
//
//   node scripts/guard-design.mjs guard-designs/x.json shell:Shell=shell.stl liner:Liner=liner.stl
//
// A fourth field moves a part toward the leg, in mm, for a model drawn pulled
// apart: shell:Shell:3.5=shell.stl
//
// Build the package first (pnpm --filter @forms/shared build).
import { readFileSync, writeFileSync } from 'node:fs';

import { MeshoptSimplifier } from 'meshoptimizer';

import { readGuardDesign } from '../dist/guardDesign.js';
import { buildGuardDesign } from '../dist/guardDesignBuild.js';

const [out, ...specs] = process.argv.slice(2);
if (!out || specs.length === 0) {
  console.error('usage: guard-design.mjs out.json id:Name=part.stl ...');
  process.exit(1);
}
await MeshoptSimplifier.ready;
const parts = specs.map((spec) => {
  const [, id, name, drop = '0', path] = /^([^:]+):([^:=]+)(?::([\d.]+))?=(.+)$/.exec(spec) ?? [];
  if (!path) throw new Error(`cannot read "${spec}"`);
  const file = readFileSync(path);
  return {
    id,
    name,
    dropMm: Number(drop),
    stl: file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength),
  };
});
const design = buildGuardDesign(
  parts,
  ({ positions, indices }, target) =>
    MeshoptSimplifier.simplify(indices, positions, 3, target * 3, 0.01)[0],
);
writeFileSync(out, `${JSON.stringify(design, null, 2)}\n`);
for (const mesh of readGuardDesign(design)) {
  const range = [0, 1, 2].map((k) => {
    const values = mesh.uvh.filter((_, i) => i % 3 === k);
    return `${Math.min(...values).toFixed(2)}..${Math.max(...values).toFixed(2)}`;
  });
  console.log(out, mesh.id, `${mesh.indices.length / 3} triangles`, 'u v h', ...range);
}
