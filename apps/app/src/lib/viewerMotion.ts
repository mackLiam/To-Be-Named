/** The 3D viewer's entrance and turning, as pure functions of time. */

/** Three-quarter view: shows the guard's curve and its liner edge. */
export const RESTING_YAW = -0.38;

const SCALE_MS = 180;
const TURN_MS = 1200;
const LAND_MS = 250;
export const INTRO_MS = TURN_MS + LAND_MS;
const LAND_FROM_MM = 70;
const GLIDE_PER_SECOND = 14;
const ARRIVED_RAD = 0.002;

const unit = (v: number) => Math.min(1, Math.max(0, v));
const easeOut = (s: number) => 1 - (1 - s) ** 3;

/** The leg grows in and makes a half turn, then the guard lands on the shin. */
export function introAt(ms: number) {
  const land = unit((ms - TURN_MS) / LAND_MS);
  return {
    scale: 0.94 + 0.06 * easeOut(unit(ms / SCALE_MS)),
    yaw: RESTING_YAW - Math.PI * (1 - easeOut(unit(ms / TURN_MS))),
    guardVisible: land > 0,
    guardOffsetMm: LAND_FROM_MM * (1 - easeOut(land)),
  };
}

/** Exponential glide, snapping once close so an on-demand canvas can stop. */
export function yawToward(yaw: number, target: number, seconds: number): number {
  const next = yaw + (target - yaw) * unit(seconds * GLIDE_PER_SECOND);
  return Math.abs(target - next) < ARRIVED_RAD ? target : next;
}

export function isSidewaysDrag(dx: number, dy: number): boolean {
  return Math.abs(dx) > 6 && Math.abs(dx) > 1.2 * Math.abs(dy);
}
