import { DEFAULT_TEMPLATE } from './fitPreview';
import type { Coverage } from './guardGeometry';

/**
 * Where a customer put the guard on their legs and how big they made it. One answer for
 * both legs: `around` is measured toward the outside, so it mirrors by itself. Pure.
 * For looking at only: the made guard does not follow it yet (docs/DESIGN.md 7a.6).
 */
export interface Placement {
  /** 1 is the guard as designed. */
  size: number;
  /** Up the leg from there, as a share of leg length. */
  up: number;
  /** Radians round the leg from there, toward the outside. */
  around: number;
}

export const AS_DESIGNED: Placement = { size: 1, up: 0, around: 0 };

const SIZE = [0.6, 1.15] as const;
const AROUND = 0.35;
/** Share of leg length a guard stays between: clear of the foot and of the knee. */
const REACH = [0.08, 0.95] as const;
/** Skin to the middle of a shin, in leg lengths: turns a sideways drag into an angle. */
const RADIUS = 0.15;
export const SIZE_STEP = 0.05;

const within = (lo: number, hi: number, v: number) => Math.min(hi, Math.max(lo, v));

export function inReach({ size, up, around }: Placement): Placement {
  const { bottom, top } = DEFAULT_TEMPLATE;
  const sized = within(SIZE[0], SIZE[1], size);
  const half = ((top - bottom) / 2) * sized;
  const middle = (bottom + top) / 2;
  return {
    size: sized,
    up: within(REACH[0] + half - middle, REACH[1] - half - middle, up),
    around: within(-AROUND, AROUND, around),
  };
}

/** The band of leg it covers. */
export function coverFor(placement: Placement): Coverage {
  const { size, up, around } = inReach(placement);
  const { bottom, top, wrap } = DEFAULT_TEMPLATE;
  const middle = (bottom + top) / 2 + up;
  const half = ((top - bottom) / 2) * size;
  return { bottom: middle - half, top: middle + half, wrap, spread: size, around };
}

/** A finger moved: `perPoint` is leg lengths per point of screen, `outward` is 1 when the
 * outside of the touched leg is on the right of the screen, else -1. */
export function movedBy(
  p: Placement,
  dx: number,
  dy: number,
  perPoint: number,
  outward: 1 | -1,
): Placement {
  return inReach({
    size: p.size,
    up: p.up - dy * perPoint,
    around: p.around + (outward * dx * perPoint) / RADIUS,
  });
}

export function sizedBy(p: Placement, ratio: number): Placement {
  return Number.isFinite(ratio) && ratio > 0 ? inReach({ ...p, size: p.size * ratio }) : p;
}

/** One press of plus or minus, landing on whole steps. */
export function stepSize(p: Placement, direction: 1 | -1): Placement {
  const size = (Math.round(p.size / SIZE_STEP) + direction) * SIZE_STEP;
  return inReach({ ...p, size });
}

export function canStep(p: Placement, direction: 1 | -1): boolean {
  return direction === 1 ? p.size < SIZE[1] - 0.001 : p.size > SIZE[0] + 0.001;
}

export function isAsDesigned({ size, up, around }: Placement): boolean {
  return Math.abs(size - 1) < 0.005 && Math.abs(up) < 0.002 && Math.abs(around) < 0.01;
}

export type Placements = Readonly<Record<string, Placement>>;

/** Stored placements by product id; anything unreadable is left out. Never throws. */
export function parsePlacements(raw: string | null): Placements {
  let value: unknown;
  try {
    value = JSON.parse(raw ?? 'null');
  } catch {
    return {};
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([id, p]) => {
      const { size, up, around } = (p ?? {}) as Record<string, unknown>;
      const read = { size, up, around } as Placement;
      return [size, up, around].every(Number.isFinite) ? [[id, inReach(read)]] : [];
    }),
  );
}
