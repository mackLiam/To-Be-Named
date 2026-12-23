import type { Product } from '../lib/api';
import { guardPaint } from '../lib/guardColors';
import { useGuardDesign } from './useGuardDesign';
import { usePicks } from './usePicks';

/** What the legs wear for a picked guard: its shape and its picked colors. The
 * guard before it stays on, in its own colors, until the new one is ready. */
export function useWornGuard(products: readonly Product[], picked: Product | undefined) {
  const { picks } = usePicks();
  const { shown, failedId, retry } = useGuardDesign(picked?.id);
  const failed = picked !== undefined && failedId === picked.id;
  const worn = failed || !picked ? undefined : products.find((p) => p.id === shown?.productId);
  return {
    design: worn && shown ? shown.design : null,
    paint: guardPaint(worn?.colorOptions ?? [], worn && picks[worn.id]),
    loading: picked !== undefined && !failed && shown?.productId !== picked.id,
    failed,
    retry,
  };
}
