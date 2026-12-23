import type { SupportedStorage } from '@supabase/supabase-js';

import { cartStorage } from './cartStorage';
import { isAsDesigned, parsePlacements, type Placement, type Placements } from './placement';

const KEY = 'forms.guard-placements';

/** Where the customer put each guard, by product id, kept on the device. */
export function createPlacementStore(storage: SupportedStorage | undefined) {
  let state: Placements = {};
  const listeners = new Set<() => void>();
  // One write at a time: the native store writes in pieces.
  let saving: Promise<void> = Promise.resolve();

  function set(next: Placements) {
    state = next;
    listeners.forEach((listener) => listener());
  }

  const ready = (async () => {
    try {
      const stored = parsePlacements((await storage?.getItem(KEY)) ?? null);
      // Moved before the read finished: that is newer.
      set({ ...stored, ...state });
    } catch {
      // Unreadable: every guard sits as designed.
    }
  })();

  return {
    ready,
    get: () => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Resolves once stored; one that cannot be stored lasts until the app closes. */
    place(productId: string, placement: Placement): Promise<void> {
      set({ ...state, [productId]: placement });
      saving = Promise.all([ready, saving])
        .then(() => {
          const moved = Object.entries(state).filter(([, p]) => !isAsDesigned(p));
          return storage?.setItem(KEY, JSON.stringify(Object.fromEntries(moved)));
        })
        .catch(() => undefined);
      return saving;
    },
  };
}

export const placementStore = createPlacementStore(cartStorage);
