import { describe, expect, it } from 'vitest';

import { INTRO_MS, introAt, isSidewaysDrag, RESTING_YAW, yawToward } from './viewerMotion';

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

describe('yawToward', () => {
  it('arrives exactly, so the canvas stops drawing', () => {
    let yaw = 0;
    let frames = 0;
    while (yaw !== 1 && frames < 200) {
      yaw = yawToward(yaw, 1, 1 / 60);
      frames++;
    }
    expect(yaw).toBe(1);
    expect(frames).toBeLessThan(60);
  });

  it('never overshoots on a long frame', () => {
    expect(yawToward(0, 1, 5)).toBe(1);
  });
});

describe('isSidewaysDrag', () => {
  it('leaves vertical and tiny drags to the page', () => {
    expect(isSidewaysDrag(30, 5)).toBe(true);
    expect(isSidewaysDrag(-30, 5)).toBe(true);
    expect(isSidewaysDrag(10, 30)).toBe(false);
    expect(isSidewaysDrag(3, 0)).toBe(false);
  });
});
