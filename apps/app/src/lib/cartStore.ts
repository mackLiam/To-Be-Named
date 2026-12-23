import type { SupportedStorage } from '@supabase/supabase-js';

import { EMPTY_CART, parseCart, type Cart } from './cart';
import { cartStorage } from './cartStorage';

/** The live cart, kept on the device across restarts. */
export interface CartState {
  cart: Cart;
  /** False until the stored cart was read. */
  loaded: boolean;
  /** Asking the server whether the payment last opened went through. */
  checking: boolean;
}

const KEY = 'forms.cart';

export function createCartStore(storage: SupportedStorage | undefined) {
  let state: CartState = { cart: EMPTY_CART, loaded: false, checking: false };
  let early: ((cart: Cart) => Cart)[] = [];
  const listeners = new Set<() => void>();
  // One write at a time: the native store writes in pieces.
  let saving: Promise<void> = Promise.resolve();

  function set(next: CartState) {
    state = next;
    listeners.forEach((listener) => listener());
  }

  function save(): Promise<void> {
    // A cart that cannot be stored still works until the app closes.
    saving = saving
      .then(() => storage?.setItem(KEY, JSON.stringify(state.cart)))
      .catch(() => undefined);
    return saving;
  }

  const ready = (async () => {
    let raw: string | null = null;
    try {
      raw = (await storage?.getItem(KEY)) ?? null;
    } catch {
      // Unreadable: start empty.
    }
    set({
      ...state,
      cart: early.reduce((cart, change) => change(cart), parseCart(raw)),
      loaded: true,
    });
    if (early.length > 0) void save();
    early = [];
  })();

  return {
    ready,
    get: () => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Resolves once the change is stored. */
    update(change: (cart: Cart) => Cart): Promise<void> {
      if (!state.loaded) {
        early.push(change);
        return ready.then(() => saving);
      }
      set({ ...state, cart: change(state.cart) });
      return save();
    },
    setChecking(checking: boolean): void {
      set({ ...state, checking });
    },
  };
}

export const cartStore = createCartStore(cartStorage);
