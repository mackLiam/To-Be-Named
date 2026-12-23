import { describe, expect, it } from 'vitest';

import {
  allocateScanId,
  canCapture,
  createCaptureSession,
  currentLeg,
  isSessionComplete,
  markUploaded,
  parseResume,
  resumeParams,
} from './captureSession';

function ids() {
  let n = 0;
  return () => `id-${++n}`;
}

describe('captureSession', () => {
  it('starts on the left leg with a fresh pair id and nothing allocated', () => {
    const session = createCaptureSession(ids());
    expect(session.pairId).toBe('id-1');
    expect(currentLeg(session)).toBe('L');
    expect(canCapture(session, 'L')).toBe(true);
    expect(canCapture(session, 'R')).toBe(false);
    expect(session.scanIds).toEqual({ L: null, R: null });
    expect(isSessionComplete(session)).toBe(false);
  });

  it('runs L then R, then completes with both scan ids and the same pair id', () => {
    const newId = ids();
    let session = createCaptureSession(newId);
    const left = allocateScanId(session, 'L', newId);
    session = markUploaded(left.session, 'L', left.scanId);
    expect(currentLeg(session)).toBe('R');

    const right = allocateScanId(session, 'R', newId);
    session = markUploaded(right.session, 'R', right.scanId);
    expect(isSessionComplete(session)).toBe(true);
    expect(currentLeg(session)).toBeNull();
    expect(session).toEqual({
      pairId: 'id-1',
      legs: ['L', 'R'],
      scanIds: { L: 'id-2', R: 'id-3' },
      uploaded: { L: true, R: true },
    });
  });

  it('reuses a leg scan id across repeated allocations (retry and recapture)', () => {
    const newId = ids();
    const first = allocateScanId(createCaptureSession(newId), 'L', newId);
    const second = allocateScanId(first.session, 'L', newId);
    expect(second.scanId).toBe(first.scanId);
    expect(second.session).toBe(first.session);
  });

  it('never allows recapturing an uploaded leg', () => {
    const newId = ids();
    const { session, scanId } = allocateScanId(createCaptureSession(newId), 'L', newId);
    const after = markUploaded(session, 'L', scanId);
    expect(canCapture(after, 'L')).toBe(false);
    const done = markUploaded(after, 'R', 'x');
    expect(canCapture(done, 'L')).toBe(false);
    expect(canCapture(done, 'R')).toBe(false);
  });

  it('does not mutate the input session', () => {
    const newId = ids();
    const session = createCaptureSession(newId);
    allocateScanId(session, 'L', newId);
    markUploaded(session, 'L', 'x');
    expect(session.scanIds).toEqual({ L: null, R: null });
    expect(session.uploaded).toEqual({ L: false, R: false });
  });
});

describe('scanning one leg again', () => {
  const pairId = '3f944f00-b15c-460f-859a-054699896de1';

  it('captures only the failed leg, into the same pair', () => {
    const newId = ids();
    const session = createCaptureSession(newId, { pairId, legs: ['R'] });
    expect(session.pairId).toBe(pairId);
    expect(currentLeg(session)).toBe('R');
    expect(canCapture(session, 'L')).toBe(false);
    const right = allocateScanId(session, 'R', newId);
    expect(isSessionComplete(markUploaded(right.session, 'R', right.scanId))).toBe(true);
  });

  it('keeps left before right when both legs are scanned again', () => {
    expect(createCaptureSession(ids(), { pairId, legs: ['R', 'L'] }).legs).toEqual(['L', 'R']);
  });

  it('round-trips through the route', () => {
    expect(parseResume(resumeParams({ pairId, legs: ['R'] }))).toEqual({ pairId, legs: ['R'] });
    expect(parseResume(resumeParams({ pairId, legs: ['L', 'R'] }))).toEqual({
      pairId,
      legs: ['L', 'R'],
    });
  });

  it.each([
    {},
    { pairId },
    { pairId, legs: '' },
    { pairId, legs: 'X' },
    { pairId: 'not-a-uuid', legs: 'R' },
    { pairId: [pairId], legs: 'R' },
  ])('starts a new pair for %j', (params) => {
    expect(parseResume(params)).toBeNull();
  });
});
