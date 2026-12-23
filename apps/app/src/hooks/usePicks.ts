import { useSyncExternalStore } from 'react';

import { getPicks, subscribePicks } from '../lib/pickStore';

export function usePicks() {
  return useSyncExternalStore(subscribePicks, getPicks, getPicks);
}
