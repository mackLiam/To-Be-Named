import { inward, type LegSide } from './legShape';

/** The 3D viewer's entrance, turning and framing, as pure functions of time. */

/** Shared turn, on top of each leg's own restingTurn. */
export const RESTING_YAW = 0;
/** Looking slightly down shows the guard's top edge and the floor. */
export const RESTING_PITCH = 0.08;
export const PITCH_RANGE = [-0.1, 0.6] as const;
export const ZOOM_RANGE = [1, 2.2] as const;

const SCALE_MS = 180;
const TURN_MS = 1200;
const LAND_MS = 250;
export const INTRO_MS = TURN_MS + LAND_MS;
const LAND_FROM_MM = 70;
const GLIDE_PER_SECOND = 9;
const ARRIVED = 0.002;
const SPIN_DECAY_PER_SECOND = 5;
const SPIN_STOPS_AT = 0.06;
const MAX_SPIN = 9;

const unit = (v: number) => Math.min(1, Math.max(0, v));
const within = ([lo, hi]: readonly [number, number], v: number) => Math.min(hi, Math.max(lo, v));
const easeOut = (s: number) => 1 - (1 - s) ** 3;

/** The legs grow in and make a half turn, then the guards land on the shins. */
export function introAt(ms: number) {
  const land = unit((ms - TURN_MS) / LAND_MS);
  return {
    scale: 0.94 + 0.06 * easeOut(unit(ms / SCALE_MS)),
    yaw: RESTING_YAW - Math.PI * (1 - easeOut(unit(ms / TURN_MS))),
    guardVisible: land > 0,
    guardOffsetMm: LAND_FROM_MM * (1 - easeOut(land)),
  };
}

const LIFT_MS = 100;
const PRESS_MS = 180;
export const SWAP_MS = LIFT_MS + PRESS_MS;
const LIFT_MM = 12;

/** Changing guards: the old one lifts off the shin, the new one presses on. */
export function swapAt(ms: number) {
  const lift = unit(ms / LIFT_MS);
  const press = easeOut(unit((ms - LIFT_MS) / PRESS_MS));
  return lift < 1
    ? { incoming: false, offsetMm: LIFT_MM * lift, opacity: 1 - lift }
    : { incoming: true, offsetMm: LIFT_MM * (1 - press), opacity: press };
}

/** Exponential glide, snapping once close so an on-demand canvas can stop. */
export function glide(value: number, target: number, seconds: number): number {
  const next = value + (target - value) * (1 - Math.exp(-seconds * GLIDE_PER_SECOND));
  return Math.abs(target - next) < ARRIVED ? target : next;
}

export interface Orbit {
  yaw: number;
  pitch: number;
  zoom: number;
  /** Radians per second left over from a flick. */
  spin: number;
  /** Set to glide there; any touch clears it. */
  target: { yaw: number; pitch: number; zoom: number } | null;
}

export function restingOrbit(): Orbit {
  return { yaw: RESTING_YAW, pitch: RESTING_PITCH, zoom: 1, spin: 0, target: null };
}

const RADIANS_PER_PX = 0.01;

/** One finger moved: spin, and tilt within limits. */
export function dragged(o: Orbit, dx: number, dy: number): Orbit {
  return {
    ...o,
    yaw: o.yaw + dx * RADIANS_PER_PX,
    pitch: within(PITCH_RANGE, o.pitch + dy * RADIANS_PER_PX * 0.6),
    spin: 0,
    target: null,
  };
}

export function pinched(o: Orbit, ratio: number): Orbit {
  const zoom = Number.isFinite(ratio) && ratio > 0 ? o.zoom * ratio : o.zoom;
  return { ...o, zoom: within(ZOOM_RANGE, zoom), spin: 0, target: null };
}

/** Let go with the finger still moving, in px per second. */
export function flicked(o: Orbit, pxPerSecond: number): Orbit {
  return { ...o, spin: within([-MAX_SPIN, MAX_SPIN], pxPerSecond * RADIANS_PER_PX) };
}

/** Home by the short way round, however far it was spun. */
export function sentHome(o: Orbit): Orbit {
  const turn = 2 * Math.PI;
  const yaw = RESTING_YAW + Math.round((o.yaw - RESTING_YAW) / turn) * turn;
  return { ...o, spin: 0, target: { yaw, pitch: RESTING_PITCH, zoom: 1 } };
}

/** One frame on. Returns the same object once nothing moves. */
export function stepOrbit(o: Orbit, seconds: number): Orbit {
  if (o.target) {
    const { target } = o;
    const yaw = glide(o.yaw, target.yaw, seconds);
    const pitch = glide(o.pitch, target.pitch, seconds);
    const zoom = glide(o.zoom, target.zoom, seconds);
    const there = yaw === target.yaw && pitch === target.pitch && zoom === target.zoom;
    return { yaw, pitch, zoom, spin: 0, target: there ? null : target };
  }
  if (o.spin === 0) return o;
  const spin = o.spin * Math.exp(-seconds * SPIN_DECAY_PER_SECOND);
  return { ...o, yaw: o.yaw + spin * seconds, spin: Math.abs(spin) < SPIN_STOPS_AT ? 0 : spin };
}

/** More than a tap. Any direction turns the legs: the page does not scroll under
 * them (useScrollLock). */
export function isDrag(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) > 6;
}

export type Focus = LegSide | 'both';

/** Each leg's own turn at rest. On its own, a three-quarter view that shows the
 * guard's curve and liner edge; as a pair, both toes point a little outward. */
export function restingTurn(focus: Focus, side: LegSide): number {
  return focus === 'both' ? 0.26 * inward(side) : -0.38;
}

const HALF_SPREAD = 0.25;

/** Where a leg stands, in leg lengths. They face us, so left is on our right. */
export function legSpread(side: LegSide): number {
  return HALF_SPREAD * inward(side);
}

export interface Frame {
  x: number;
  y: number;
  distance: number;
}

/** The canvas in points, and how much of it the controls cover. */
export interface Viewport {
  width: number;
  height: number;
  top: number;
  bottom: number;
}

// What must stay in view, in leg lengths above the floor. The foot reaches
// toward the camera, so it shows below the floor line it stands on.
const PAIR_VIEW = { from: -0.09, to: 1.46, width: 1.3 };
const LEG_VIEW = { from: -0.09, to: 1.42, width: 0.85 };

/** What must stay in view, in leg lengths above the floor. */
export interface View {
  from: number;
  to: number;
  width: number;
}

/** Where the camera looks and from how far, so the legs, or `only` this much, fill the
 * clear part. */
export function frameFor(
  focus: Focus,
  pair: boolean,
  port: Viewport,
  fovDegrees: number,
  only?: View,
): Frame {
  const { from, to, width } = only ?? (pair && focus === 'both' ? PAIR_VIEW : LEG_VIEW);
  const clear = Math.max(port.height - port.top - port.bottom, port.height * 0.3, 1);
  const perPoint = Math.max((to - from) / clear, width / Math.max(port.width, 1));
  const seen = perPoint * Math.max(port.height, 1);
  return {
    x: pair && focus !== 'both' ? legSpread(focus) : 0,
    y: (from + to) / 2 + (perPoint * (port.top - port.bottom)) / 2,
    distance: seen / (2 * Math.tan((fovDegrees * Math.PI) / 360)),
  };
}
