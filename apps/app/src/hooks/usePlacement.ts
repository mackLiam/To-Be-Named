import { useSyncExternalStore } from 'react';

import { AS_DESIGNED } from '../lib/placement';
import { placementStore } from '../lib/placementStore';

/** Where the customer put this guard on their legs. */
export function usePlacement(productId: string) {
  const all = useSyncExternalStore(
    placementStore.subscribe,
    placementStore.get,
    placementStore.get,
  );
  return all[productId] ?? AS_DESIGNED;
}
