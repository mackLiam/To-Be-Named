// Where a customer put their guard and how big they made it, as an order keeps it
// (orders.placement). SQL side: supabase/migrations/0032_order_placement.sql holds the
// same limits; change both together, and docs/DESIGN.md 7a.6.

/** One answer for both legs: `around` is measured toward the outside, so it mirrors. */
export interface Placement {
  /** 1 is the guard as designed. */
  size: number;
  /** Up the leg from there, as a share of leg length. */
  up: number;
  /** Radians round the leg from there, toward the outside. */
  around: number;
}

/** The band of leg a guard covers as designed, as shares of leg length from the ankle. */
export const GUARD_BAND = { bottom: 0.2, top: 0.8 } as const;
export const PLACEMENT_SIZE = { min: 0.6, max: 1.15 } as const;
export const MAX_PLACEMENT_AROUND = 0.35;
/** Shares of leg length a guard stays between: clear of the foot and of the knee. */
export const PLACEMENT_REACH = { bottom: 0.08, top: 0.95 } as const;

export const AS_DESIGNED: Placement = { size: 1, up: 0, around: 0 };

const within = (lo: number, hi: number, v: number) => Math.min(hi, Math.max(lo, v));

/** The nearest placement that is allowed. */
export function inReach({ size, up, around }: Placement): Placement {
  const { bottom, top } = GUARD_BAND;
  const sized = within(PLACEMENT_SIZE.min, PLACEMENT_SIZE.max, size);
  const half = ((top - bottom) / 2) * sized;
  const middle = (bottom + top) / 2;
  return {
    size: sized,
    up: within(PLACEMENT_REACH.bottom + half - middle, PLACEMENT_REACH.top - half - middle, up),
    around: within(-MAX_PLACEMENT_AROUND, MAX_PLACEMENT_AROUND, around),
  };
}

export function isAsDesigned({ size, up, around }: Placement): boolean {
  return Math.abs(size - 1) < 0.005 && Math.abs(up) < 0.002 && Math.abs(around) < 0.01;
}

const round = (v: number) => Math.round(v * 10_000) / 10_000;

/**
 * What an order stores: null for a guard nobody moved, undefined when it is not a
 * placement a guard may have. Refused rather than corrected: nobody should pay for a
 * guard somewhere other than where they put it.
 */
export function orderPlacement(value: unknown): Placement | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { size, up, around } = value as Record<string, unknown>;
  if (![size, up, around].every(Number.isFinite)) return undefined;
  const asked = { size, up, around } as Placement;
  const held = inReach(asked);
  // Loose enough for rounding, and no looser.
  const off = (['size', 'up', 'around'] as const).some(
    (k) => Math.abs(asked[k] - held[k]) > 0.0002,
  );
  if (off) return undefined;
  if (isAsDesigned(held)) return null;
  return { size: round(held.size), up: round(held.up), around: round(held.around) };
}

/** "85% size, 3% of leg length higher, 5 degrees toward the outside". Empty as designed. */
export function placementLabel(placement: Placement | null | undefined): string {
  if (!placement) return '';
  const { size, up, around } = placement;
  const percent = Math.round(Math.abs(up) * 1000) / 10;
  const degrees = Math.round((Math.abs(around) * 180) / Math.PI);
  return [
    `${Math.round(size * 100)}% size`,
    percent > 0 && `${percent}% of leg length ${up > 0 ? 'higher' : 'lower'}`,
    degrees > 0 && `${degrees} degrees toward the ${around > 0 ? 'outside' : 'inside'}`,
  ]
    .filter(Boolean)
    .join(', ');
}
