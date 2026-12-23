import { describe, expect, it } from 'vitest';

import { CONSENT_VERSION, giveConsent } from './scanConsent';

describe('scan consent', () => {
  it('records the answer, its time and which question it answered', () => {
    expect(giveConsent('child', new Date('2026-12-23T01:00:00Z'))).toEqual({
      version: CONSENT_VERSION,
      subject: 'child',
      at: '2026-12-23T01:00:00.000Z',
    });
  });
});
