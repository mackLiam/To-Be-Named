// A guard design for the 3D preview: the real CAD parts, slimmed down and stored
// relative to the shin instead of in millimeters across it, so one design can be
// drawn on any leg. Also what is printed for a product whose
// cad_model provider is guard_design; any other product's guard comes from the
// CAD model (docs/DESIGN.md 7a.6). SQL side: migration 0029_guard_designs.sql.
//
// Each vertex is three signed 16-bit numbers:
//   u  how far round from the shin crest, 1 = the guard's own edge; negative is
//      the inner side of the leg
//   v  how far up, 0 = the bottom end, 1 = the top end
//   h  how far off the skin, in mm
// Designs are a left guard; a right one is its mirror image.

export const GUARD_DESIGN_FORMAT = 'forms.guard-design';
export const MAX_DESIGN_PARTS = 6;
export const MAX_PART_VERTICES = 20000;
/** Stored JSON size; the same bound as in migration 0029. */
export const MAX_DESIGN_BYTES = 1_000_000;

const UV_SCALE = 20000;
const MM_SCALE = 500;
const LIMIT = 32767;
const PART_ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_NAME = 30;

export interface GuardDesignPart {
  /** Same ids as products.color_options parts, so a picked color finds its part. */
  id: string;
  name: string;
  /** base64 of little-endian int16 triples (u, v, h). */
  vertices: string;
  /** base64 of little-endian uint16 triangle corners. */
  indices: string;
}

export interface GuardDesign {
  format: typeof GUARD_DESIGN_FORMAT;
  version: 1;
  parts: GuardDesignPart[];
}

export interface DesignMesh {
  id: string;
  name: string;
  /** u, v, h per vertex. */
  uvh: Float32Array;
  indices: Uint16Array;
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const CODES = new Map([...ALPHABET].map((char, i) => [char, i]));

// Written out because React Native, Node and browsers share no typed built-in.
function toBase64(bytes: Uint8Array): string {
  const out: string[] = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    const n = (bytes[i]! << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out.push(
      ALPHABET[n >> 18]!,
      ALPHABET[(n >> 12) & 63]!,
      b === undefined ? '=' : ALPHABET[(n >> 6) & 63]!,
      c === undefined ? '=' : ALPHABET[n & 63]!,
    );
  }
  return out.join('');
}

function fromBase64(text: string): Uint8Array | null {
  if (text.length % 4 !== 0) return null;
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((text.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    let n = 0;
    for (let k = i; k < i + 4; k++) {
      const code = k >= text.length - pad ? 0 : CODES.get(text[k]!);
      if (code === undefined) return null;
      n = (n << 6) | code;
    }
    for (const shift of [16, 8, 0]) {
      if (o < out.length) out[o++] = (n >> shift) & 255;
    }
  }
  return out;
}

export function encodeGuardDesign(meshes: readonly DesignMesh[]): GuardDesign {
  return {
    format: GUARD_DESIGN_FORMAT,
    version: 1,
    parts: meshes.map(({ id, name, uvh, indices }) => {
      const vertices = new DataView(new ArrayBuffer(uvh.length * 2));
      uvh.forEach((value, i) => {
        const scaled = Math.round(value * (i % 3 === 2 ? MM_SCALE : UV_SCALE));
        vertices.setInt16(i * 2, Math.min(LIMIT, Math.max(-LIMIT, scaled)), true);
      });
      const corners = new DataView(new ArrayBuffer(indices.length * 2));
      indices.forEach((value, i) => corners.setUint16(i * 2, value, true));
      return {
        id,
        name,
        vertices: toBase64(new Uint8Array(vertices.buffer)),
        indices: toBase64(new Uint8Array(corners.buffer)),
      };
    }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readPart(value: unknown): DesignMesh | null {
  if (!isRecord(value)) return null;
  const { id, name, vertices, indices } = value;
  if (typeof id !== 'string' || id.length > MAX_NAME || !PART_ID_RE.test(id)) return null;
  if (typeof name !== 'string' || name.trim() === '' || name.length > MAX_NAME) return null;
  if (typeof vertices !== 'string' || typeof indices !== 'string') return null;
  if (vertices.length > MAX_DESIGN_BYTES || indices.length > MAX_DESIGN_BYTES) return null;
  const points = fromBase64(vertices);
  const corners = fromBase64(indices);
  if (!points || !corners) return null;
  const count = points.length / 6;
  if (!Number.isInteger(count) || count < 4 || count > MAX_PART_VERTICES) return null;
  if (corners.length === 0 || corners.length % 6 !== 0) return null;
  const pointView = new DataView(points.buffer);
  const cornerView = new DataView(corners.buffer);
  const uvh = Float32Array.from({ length: count * 3 }, (_, i) => {
    return pointView.getInt16(i * 2, true) / (i % 3 === 2 ? MM_SCALE : UV_SCALE);
  });
  const index = Uint16Array.from({ length: corners.length / 2 }, (_, i) =>
    cornerView.getUint16(i * 2, true),
  );
  return index.every((i) => i < count) ? { id, name, uvh, indices: index } : null;
}

/** Null for anything that is not a well-formed design. Never throws. */
export function readGuardDesign(value: unknown): DesignMesh[] | null {
  if (!isRecord(value) || value.format !== GUARD_DESIGN_FORMAT || value.version !== 1) return null;
  const { parts } = value;
  if (!Array.isArray(parts) || parts.length === 0 || parts.length > MAX_DESIGN_PARTS) return null;
  const meshes: DesignMesh[] = [];
  for (const part of parts) {
    const mesh = readPart(part);
    if (!mesh || meshes.some((other) => other.id === mesh.id)) return null;
    meshes.push(mesh);
  }
  return meshes;
}
