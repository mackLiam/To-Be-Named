/**
 * Who said yes to scanning these legs. A scan is a body scan, often of a child, so the
 * scan screen asks every time it opens: a stored answer would put the last person's yes
 * on the next person's legs. Every scan carries the answer in capture_meta.
 * Raise the version when the question or the documents behind it change.
 */
export const CONSENT_VERSION = 1;

export const SCAN_SUBJECTS = [
  { id: 'self', label: 'Mine', detail: 'I am 18 or older.' },
  { id: 'child', label: 'My child', detail: 'I am their parent or guardian.' },
  { id: 'adult', label: 'Another adult', detail: 'They said yes to this scan.' },
] as const;

export type ScanSubject = (typeof SCAN_SUBJECTS)[number]['id'];

/** What the scan's capture_meta records. The scan row already has its owner. */
export type ScanConsent = {
  version: number;
  subject: ScanSubject;
  /** ISO time of the answer. */
  at: string;
};

export function giveConsent(subject: ScanSubject, now: Date): ScanConsent {
  return { version: CONSENT_VERSION, subject, at: now.toISOString() };
}
