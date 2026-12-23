import { GUARD_BAND, inReach, PLACEMENT_SIZE, type Placement } from '@forms/shared/placement';

import { DEFAULT_TEMPLATE } from './fitPreview';
import type { Coverage } from './guardGeometry';

/**
 * Moving and sizing a guard on the legs. What a placement is and its limits are in
 * packages/shared, because orders keep it too (docs/DESIGN.md 7a.6). Pure.
 */
export { AS_DESIGNED, inReach, isAsDesigned, type Placement } from '@forms/shared/placement';

/** Skin to the middle of a shin, in leg lengths: turns a sideways drag into an angle. */
const RADIUS = 0.15;
export const SIZE_STEP = 0.05;

/** The band of leg it covers. */
export function coverFor(placement: Placement): Coverage {
  const { size, up, around } = inReach(placement);
  const { bottom, top } = GUARD_BAND;
  const { wrap } = DEFAULT_TEMPLATE;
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
  return direction === 1
    ? p.size < PLACEMENT_SIZE.max - 0.001
    : p.size > PLACEMENT_SIZE.min + 0.001;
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
