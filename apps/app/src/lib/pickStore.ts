import type { ColorPicks } from '@forms/shared/colors';

/**
 * Color picks, per product, for as long as the app is open: chosen on the guard's
 * page, shown on the leg and copied into the cart. Picks are ids and may go
 * stale; every reader passes them through resolvePicks.
 */
interface PickState {
  picks: Readonly<Record<string, ColorPicks>>;
}

let state: PickState = { picks: {} };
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
