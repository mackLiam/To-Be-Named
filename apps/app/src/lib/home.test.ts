import { describe, expect, it } from 'vitest';

import { homeState } from './home';
import type { Scan, ScanSession } from './library';

const scan = (leg: 'L' | 'R', status: Scan['status']): Scan => ({
  id: leg,
  leg,
  status,
  pairId: 'p',
  createdAt: '2026-09-01T00:00:00Z',
  failedStep: null,
});
const session = (left: Scan['status'] | null, right: Scan['status'] | null): ScanSession => ({
  key: 'p',
  left: left && scan('L', left),
  right: right && scan('R', right),
  createdAt: '2026-09-01T00:00:00Z',
});

describe('homeState', () => {
  it.each([
    ['no scan yet', undefined, 'Start a scan', 'capture'],
    ['measuring', session('ready', 'processing'), 'View scan', 'scan'],
    ['a measured pair', session('ready', 'ready'), 'Pick your guards', 'shop'],
    ['one measured leg', session('ready', null), 'Scan the other leg', 'capture'],
    ['a failed leg', session('ready', 'failed'), 'Scan again', 'capture'],
  ] as const)('offers one action for %s', (_name, newest, label, to) => {
    expect(homeState(newest, true).action).toEqual({ label, to });
  });

  it('never offers a scan where scanning is impossible', () => {
    expect(homeState(undefined, false).action).toBeNull();
    expect(homeState(session('ready', 'failed'), false).action).toBeNull();
    expect(homeState(session('ready', 'ready'), false).action?.to).toBe('shop');
  });
});
