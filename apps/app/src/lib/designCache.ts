import type { DesignMesh } from '@forms/shared/guardDesign';

import { getGuardDesign } from './api';

/** Designs already fetched, kept while the app is open: flipping between guards
 * should be instant the second time. A failure is not kept, so it can be retried. */
export function designCache(fetch: (productId: string) => Promise<DesignMesh[]>) {
  const kept = new Map<string, Promise<DesignMesh[]>>();
  return (productId: string): Promise<DesignMesh[]> => {
    let design = kept.get(productId);
    if (!design) {
      design = fetch(productId);
      kept.set(productId, design);
      design.catch(() => kept.delete(productId));
    }
    return design;
  };
}

export const loadGuardDesign = designCache(getGuardDesign);
