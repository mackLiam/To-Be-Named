import type { ColorPicks } from '@forms/shared/colors';

/**
 * Color picks, per product, for as long as the app is open: chosen on the guard's
 * page, shown on the leg and carried to the order. Picks are ids and may go
 * stale; every reader passes them through resolvePicks.
 */
interface PickState {
  picks: Readonly<Record<string, ColorPicks>>;
  /** The guard looked at last, which is the one the scan result wears. */
  lastProductId: string | null;
}

let state: PickState = { picks: {}, lastProductId: null };
const listeners = new Set<() => void>();

function set(next: PickState) {
  state = next;
  listeners.forEach((listener) => listener());
}

export function getPicks(): PickState {
  return state;
}

export function subscribePicks(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function pickColor(productId: string, partId: string, colorId: string): void {
  set({
    ...state,
    picks: { ...state.picks, [productId]: { ...state.picks[productId], [partId]: colorId } },
  });
}

export function rememberProduct(productId: string): void {
  if (state.lastProductId !== productId) {
    set({ ...state, lastProductId: productId });
  }
}
