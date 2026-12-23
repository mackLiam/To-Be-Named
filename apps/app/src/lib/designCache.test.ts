import { describe, expect, it, vi } from 'vitest';

import { designCache } from './designCache';

describe('designCache', () => {
  it('fetches each guard once, even when asked twice at the same time', async () => {
    const fetch = vi.fn(async () => []);
    const load = designCache(fetch);
    await Promise.all([load('a'), load('a'), load('b')]);
    await load('a');
    expect(fetch.mock.calls).toEqual([['a'], ['b']]);
  });

  it('asks again after a failure', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([]);
    const load = designCache(fetch);
    await expect(load('a')).rejects.toThrow('offline');
    await expect(load('a')).resolves.toEqual([]);
  });
});
