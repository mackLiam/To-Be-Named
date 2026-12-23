import type { DesignMesh } from '@forms/shared/guardDesign';
import { useCallback, useEffect, useState } from 'react';

import { loadGuardDesign } from '../lib/designCache';

interface Shown {
  productId: string;
  design: DesignMesh[];
}

/**
 * The 3D shape of a guard. `shown` stays on the last guard that loaded until the
 * next one is ready, so the leg is never bare in between, and says whose it is.
 */
export function useGuardDesign(productId: string | undefined) {
  const [shown, setShown] = useState<Shown | null>(null);
  const [failedId, setFailedId] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!productId) return;
    let live = true;
    setFailedId(null);
    loadGuardDesign(productId).then(
      (design) => live && setShown({ productId, design }),
      () => live && setFailedId(productId),
    );
    return () => {
      live = false;
    };
  }, [productId, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { shown, failedId, retry };
}
