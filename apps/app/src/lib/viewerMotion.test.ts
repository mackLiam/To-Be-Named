import { describe, expect, it } from 'vitest';

import {
  dragged,
  flicked,
  frameFor,
  glide,
  INTRO_MS,
  introAt,
  isDrag,
  legSpread,
  pinched,
  PITCH_RANGE,
  RESTING_PITCH,
  RESTING_YAW,
  restingTurn,
  restingOrbit,
  sentHome,
  stepOrbit,
  SWAP_MS,
  swapAt,
  ZOOM_RANGE,
  type Orbit,
} from './viewerMotion';

/** Runs frames until nothing changes, as the on-demand canvas does. */
function settle(start: Orbit): { orbit: Orbit; frames: number } {
  let orbit = start;
  for (let frames = 0; frames < 1000; frames++) {
    const next = stepOrbit(orbit, 1 / 60);
    if (next === orbit) return { orbit, frames };
    orbit = next;
  }
  throw new Error('never settled');
}

describe('introAt', () => {
  it('starts turned away, small and without the guard', () => {
    const start = introAt(0);
    expect(start.yaw).toBeCloseTo(RESTING_YAW - Math.PI);
    expect(start.scale).toBeCloseTo(0.94);
    expect(start.guardVisible).toBe(false);
  });

  it('ends exactly at rest, and stays there past the end', () => {
    for (const ms of [INTRO_MS, INTRO_MS + 500]) {
      expect(introAt(ms)).toEqual({
        scale: 1,
        yaw: RESTING_YAW,
        guardVisible: true,
        guardOffsetMm: 0,
      });
    }
  });
});

describe('glide', () => {
  it('arrives exactly and never overshoots on a long frame', () => {
    let v = 0;
    for (let i = 0; i < 120; i++) v = glide(v, 1, 1 / 60);
    expect(v).toBe(1);
    expect(glide(0, 1, 5)).toBe(1);
  });
});

describe('orbit', () => {
  it('spins freely but tilts and zooms only within limits', () => {
    const far = dragged(restingOrbit(), 5000, 5000);
    expect(far.yaw).toBeCloseTo(RESTING_YAW + 50);
    expect(far.pitch).toBe(PITCH_RANGE[1]);
    expect(dragged(far, 0, -9999).pitch).toBe(PITCH_RANGE[0]);
    expect(pinched(restingOrbit(), 100).zoom).toBe(ZOOM_RANGE[1]);
    expect(pinched(restingOrbit(), 0.01).zoom).toBe(ZOOM_RANGE[0]);
    expect(pinched(restingOrbit(), Number.NaN).zoom).toBe(1);
  });

  it('keeps turning after a flick, then stops', () => {
    const { orbit, frames } = settle(flicked(restingOrbit(), 600));
    expect(orbit.yaw).toBeGreaterThan(RESTING_YAW + 0.8);
    expect(orbit.spin).toBe(0);
    expect(frames).toBeLessThan(75);
    expect(Math.abs(flicked(restingOrbit(), 1e6).spin)).toBeLessThan(10);
  });

  it('goes home the short way and comes to rest', () => {
    const { orbit } = settle(sentHome(pinched(dragged(restingOrbit(), 1300, 200), 2)));
    expect(Math.cos(orbit.yaw - RESTING_YAW)).toBeCloseTo(1);
    expect(Math.abs(orbit.yaw - (RESTING_YAW + 13))).toBeLessThan(Math.PI);
    expect(orbit.pitch).toBe(RESTING_PITCH);
    expect(orbit.zoom).toBe(1);
    expect(orbit.target).toBeNull();
  });

  it('is still when nothing moves', () => {
    const rest = restingOrbit();
    expect(stepOrbit(rest, 1 / 60)).toBe(rest);
  });
});

describe('framing', () => {
  it('stands the left leg on our right, toes out', () => {
    expect(legSpread('L')).toBeGreaterThan(0);
    expect(legSpread('R')).toBe(-legSpread('L'));
    expect(restingTurn('both', 'L')).toBe(-restingTurn('both', 'R'));
    expect(restingTurn('L', 'L')).toBe(restingTurn('R', 'R'));
  });

  const phone = { width: 440, height: 535, top: 62, bottom: 100 };

  it('moves in on one leg, and back until a pair fits a narrow stage', () => {
    const both = frameFor('both', true, phone, 32);
    const left = frameFor('L', true, phone, 32);
    expect(both.x).toBe(0);
    expect(left.x).toBe(legSpread('L'));
    expect(left.distance).toBeLessThan(both.distance);
    expect(frameFor('both', true, { ...phone, width: 200 }, 32).distance).toBeGreaterThan(
      both.distance,
    );
    expect(frameFor('L', false, phone, 32).x).toBe(0);
  });

  it('moves in on a guard shown by itself', () => {
    const open = { ...phone, top: 0, bottom: 0 };
    const guard = frameFor('R', false, open, 32, { from: 0.45, to: 0.95, width: 0.3 });
    expect(guard.y).toBeCloseTo(0.7);
    expect(guard.distance).toBeLessThan(frameFor('R', false, open, 32).distance);
  });

  it('lifts the legs clear of the controls, and survives an unmeasured stage', () => {
    const open = frameFor('both', true, { ...phone, top: 0, bottom: 0 }, 32);
    const covered = frameFor('both', true, { ...phone, top: 0, bottom: 100 }, 32);
    expect(covered.y).toBeLessThan(open.y);
    expect(covered.distance).toBeGreaterThan(open.distance);
    const none = frameFor('both', true, { width: 0, height: 0, top: 62, bottom: 100 }, 32);
    expect(Object.values(none).every(Number.isFinite)).toBe(true);
  });
});

describe('swapAt', () => {
  it('lifts the old guard off, then presses the new one on', () => {
    expect(swapAt(0)).toEqual({ incoming: false, offsetMm: 0, opacity: 1 });
    expect(swapAt(99)).toMatchObject({ incoming: false });
    expect(swapAt(100)).toEqual({ incoming: true, offsetMm: 12, opacity: 0 });
    expect(swapAt(SWAP_MS)).toEqual({ incoming: true, offsetMm: 0, opacity: 1 });
    expect(swapAt(9999)).toEqual(swapAt(SWAP_MS));
  });
});

describe('isDrag', () => {
  it('turns the legs in any direction, but not on a tap', () => {
    for (const [dx, dy] of [
      [30, 5],
      [-30, 5],
      [2, 30],
      [5, -5],
    ] as const) {
      expect(isDrag(dx, dy)).toBe(true);
    }
    expect(isDrag(3, -2)).toBe(false);
  });
});
