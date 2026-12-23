/**
 * Two-leg capture session: one pair id, left leg then right leg.
 *
 * Pure and immutable so the order and identity rules are testable without a
 * device. CaptureFlowController (src/hooks/useCaptureFlow.ts) holds one of these
 * and consults it before each capture and upload.
 *
 * "Scan again" on a saved pair resumes it with only the legs that need a scan.
 *
 * Identity rules, from the partial unique index on scans (pair_id, leg), which
 * ignores failed and deleted rows (migration 0028):
 * - A leg's scan id is allocated once and reused for every upload retry and
 *   every recapture of that leg until it uploads, so a pair never holds two
 *   live rows for one leg.
 * - Once a leg uploads it is never captured again in the same pair.
 */

import type { Leg } from './upload';

export const LEG_ORDER: readonly Leg[] = ['L', 'R'];

/** An existing pair to add scans to: only `legs` are captured. */
export interface ResumePair {
  pairId: string;
  legs: readonly Leg[];
}

export interface CaptureSession {
  pairId: string;
  /** The legs this session captures, in order. */
  legs: readonly Leg[];
  scanIds: Record<Leg, string | null>;
  uploaded: Record<Leg, boolean>;
}

export function createCaptureSession(
  newId: () => string,
  resume?: ResumePair | null,
): CaptureSession {
  return {
    pairId: resume?.pairId ?? newId(),
    legs: resume ? LEG_ORDER.filter((leg) => resume.legs.includes(leg)) : LEG_ORDER,
    scanIds: { L: null, R: null },
    uploaded: { L: false, R: false },
  };
}

/** The leg to capture now, or null once every leg of the session is uploaded. */
export function currentLeg(session: CaptureSession): Leg | null {
  return session.legs.find((leg) => !session.uploaded[leg]) ?? null;
}

/** Only the current leg may be captured; uploaded legs and out-of-order legs may not. */
export function canCapture(session: CaptureSession, leg: Leg): boolean {
  return currentLeg(session) === leg;
}

export function isSessionComplete(session: CaptureSession): boolean {
  return currentLeg(session) === null;
}

/** The leg's scan id, allocating it on first use. */
export function allocateScanId(
  session: CaptureSession,
  leg: Leg,
  newId: () => string,
): { session: CaptureSession; scanId: string } {
  const existing = session.scanIds[leg];
  if (existing) {
    return { session, scanId: existing };
  }
  const scanId = newId();
  return { session: { ...session, scanIds: { ...session.scanIds, [leg]: scanId } }, scanId };
}

export function markUploaded(session: CaptureSession, leg: Leg, scanId: string): CaptureSession {
  return {
    ...session,
    scanIds: { ...session.scanIds, [leg]: scanId },
    uploaded: { ...session.uploaded, [leg]: true },
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Route params for scanning `legs` into an existing pair. */
export function resumeParams({ pairId, legs }: ResumePair): { pairId: string; legs: string } {
  return { pairId, legs: legs.join('') };
}

/** Reads resumeParams back. Anything malformed (a hand-typed link) means a new pair. */
export function parseResume(params: { pairId?: unknown; legs?: unknown }): ResumePair | null {
  const { pairId, legs } = params;
  if (typeof pairId !== 'string' || !UUID.test(pairId) || typeof legs !== 'string') {
    return null;
  }
  const wanted = LEG_ORDER.filter((leg) => legs.includes(leg));
  return wanted.length > 0 ? { pairId, legs: wanted } : null;
}
