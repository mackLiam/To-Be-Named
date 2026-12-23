import { placementLabel, type Placement } from '@forms/shared/placement';

import styles from './admin.module.css';

/**
 * Where the customer put the guard. The CAD job does not read orders.placement yet
 * (docs/DESIGN.md 7a.6), so whoever prints has to know that the file differs.
 */
export function OrderPlacement({ placement }: { placement: Placement | null }) {
  if (!placement) return null;
  return (
    <div>
      {placementLabel(placement)}
      <div className={styles.formError}>
        The print file is still the standard size and place. Do not print it.
      </div>
    </div>
  );
}
