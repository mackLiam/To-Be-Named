import { describe, expect, it, vi } from 'vitest';

import { getPicks, pickColor, rememberProduct, subscribePicks } from './pickStore';

describe('pickStore', () => {
  it('keeps picks per product and part, and tells listeners until they leave', () => {
    const listener = vi.fn();
    const stop = subscribePicks(listener);
    pickColor('a', 'shell', 'black');
    pickColor('a', 'liner', 'red');
    pickColor('b', 'shell', 'white');
    expect(getPicks().picks).toEqual({
      a: { shell: 'black', liner: 'red' },
      b: { shell: 'white' },
    });
    expect(listener).toHaveBeenCalledTimes(3);
    stop();
    pickColor('a', 'shell', 'white');
    expect(getPicks().picks.a).toEqual({ shell: 'white', liner: 'red' });
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('does not notify when the same guard is opened again', () => {
    rememberProduct('a');
    const listener = vi.fn();
    const stop = subscribePicks(listener);
    rememberProduct('a');
    expect(listener).not.toHaveBeenCalled();
    rememberProduct('b');
    expect(getPicks().lastProductId).toBe('b');
    stop();
  });
});
