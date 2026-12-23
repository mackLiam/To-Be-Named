// Our own rounded guards, drawn from formulas instead of a CAD file, for the 3D preview:
// an oval outline, a domed shell and a soft rolled rim, so nothing on them has a corner.
//
//   node scripts/oval-designs.mjs            writes guard-designs/{oval,ridge,drop}.json
//
// Build the package first (pnpm --filter @forms/shared build). A shape to look at and to
// model from, not a made guard: that needs a CAD model of its own (docs/DESIGN.md 7a).
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { encodeGuardDesign, readGuardDesign } from '../dist/guardDesign.js';

const AROUND = 88;
const RINGS = 22;
const RIM = 4;

const bump = (x, width) => Math.exp(-((x / width) ** 2));
const smooth = (x) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};

/** Where the outline runs at a turn of `a` from the outer side: a superellipse, 2 is a
 * plain oval and more is fuller. `narrow` draws the lower end in. */
function outlineAt(a, { full, narrow }) {
  const p = (x) => Math.sign(x) * Math.abs(x) ** (2 / full);
  const v = (p(Math.sin(a)) + 1) / 2;
  const width = 1 - narrow * (1 - v) ** 1.5;
  return [p(Math.cos(a)) * width, v];
}

/** The outline as AROUND evenly spaced points: equal turns bunch up on the ends and leave
 * long straight steps down the sides. */
function outline(shape) {
  const fine = Array.from({ length: 20001 }, (_, i) => outlineAt((2 * Math.PI * i) / 20000, shape));
  // A guard is about this many times taller than half its width.
  const tall = 2.4;
  const along = [0];
  for (let i = 1; i < fine.length; i++) {
    const [u, v] = fine[i];
    const [pu, pv] = fine[i - 1];
    along.push(along[i - 1] + Math.hypot(u - pu, (v - pv) * tall));
  }
  let k = 0;
  return Array.from({ length: AROUND }, (_, i) => {
    while (along[k] < (along.at(-1) * i) / AROUND) k++;
    return fine[k];
  });
}

/**
 * One domed layer between h = inner and inner + thickness(u, v, r), closed by a round rim.
 * `inset` pulls its outline in from the guard's, 0 to 1.
 */
function layer({ shape, inset = 0, inner, thickness }) {
  const uvh = [];
  const indices = [];
  const edge = outline(shape);
  const at = (r, i) => {
    const [u, v] = edge[i];
    const k = r * (1 - inset);
    return [u * k, 0.5 + (v - 0.5) * k];
  };
  // Concentric rings, from the middle of the front, over the rim, to the middle of the
  // back. Each is [distance out, height above the back as a share of the thickness].
  const rows = [];
  // Rings lie closer together toward the edge, where the surface turns.
  const out = (k) => 0.965 * Math.sin((Math.PI / 2) * (k / RINGS));
  for (let k = 1; k <= RINGS; k++) rows.push([out(k), 1]);
  for (let k = 1; k < RIM * 2; k++) {
    const turn = (Math.PI * k) / (RIM * 2);
    rows.push([0.965 + 0.035 * Math.sin(turn), (1 + Math.cos(turn)) / 2]);
  }
  for (let k = RINGS; k >= 1; k--) rows.push([out(k), 0]);

  const height = (u, v, r, share) => inner + share * thickness(u, v, r);
  const middle = at(0, 0);
  uvh.push(...middle, height(...middle, 0, 1));
  for (const [r, share] of rows) {
    for (let i = 0; i < AROUND; i++) {
      const [u, v] = at(r, i);
      uvh.push(u, v, height(u, v, r, share));
    }
  }
  uvh.push(...middle, height(...middle, 0, 0));
  const last = uvh.length / 3 - 1;
  const ring = (k, i) => 1 + k * AROUND + (i % AROUND);
  for (let i = 0; i < AROUND; i++) {
    indices.push(0, ring(0, i), ring(0, i + 1));
    for (let k = 0; k < rows.length - 1; k++) {
      const [a, b, c, d] = [ring(k, i), ring(k + 1, i), ring(k + 1, i + 1), ring(k, i + 1)];
      indices.push(a, b, c, a, c, d);
    }
    indices.push(last, ring(rows.length - 1, i + 1), ring(rows.length - 1, i));
  }
  return { uvh: Float32Array.from(uvh), indices: Uint16Array.from(indices) };
}

/** Room between the skin and the foam, as in the CAD designs. */
const CLEAR_MM = 1;
const FOAM_MM = 3;
/** A shell over foam: the foam shows as a soft line all round it. */
function guard(shape, shell) {
  return [
    {
      id: 'shell',
      name: 'Shell',
      ...layer({ shape, inset: 0.045, inner: CLEAR_MM + FOAM_MM, thickness: shell }),
    },
    {
      id: 'foam',
      name: 'Foam',
      ...layer({ shape, inner: CLEAR_MM, thickness: () => FOAM_MM + 0.4 }),
    },
  ];
}

const DESIGNS = {
  // Thickest over the shin bone and thinning evenly to every side.
  oval: guard({ full: 2.5, narrow: 0.16 }, (u, v) => 3.8 + 3 * bump(u, 0.5) * bump(v - 0.55, 0.6)),
  // A spine down the shin bone and a softer rib either side, all fading out before the rim.
  ridge: guard({ full: 2.7, narrow: 0.2 }, (u, v) => {
    const fade = smooth(v / 0.25) * smooth((1 - v) / 0.25);
    return 4 + fade * (4.4 * bump(u, 0.13) + 2.4 * bump(Math.abs(u) - 0.5, 0.1));
  }),
  // Full at the calf and slim at the ankle. The middle is a second, raised oval, so the
  // thick part sits on the bone and the edge stays light.
  drop: guard({ full: 2.3, narrow: 0.42 }, (u, v, r) => 5 + 3 * (1 - smooth((r - 0.5) / 0.16))),
};

const folder = fileURLToPath(new URL('../guard-designs/', import.meta.url));
for (const [name, parts] of Object.entries(DESIGNS)) {
  const design = encodeGuardDesign(parts);
  if (!readGuardDesign(design)) throw new Error(`${name} is not a readable design`);
  writeFileSync(`${folder}${name}.json`, `${JSON.stringify(design, null, 2)}\n`);
  console.log(name, parts.map((p) => `${p.id}: ${p.indices.length / 3} triangles`).join(', '));
}
