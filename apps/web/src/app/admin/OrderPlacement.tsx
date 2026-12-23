import { placementLabel, type Placement } from '@forms/shared/placement';

/** Where the customer put the guard. The print file follows it, or is not made at all
 * (docs/DESIGN.md 7a.6). */
export function OrderPlacement({ placement }: { placement: Placement | null }) {
  if (!placement) return null;
  return <div>{placementLabel(placement)}</div>;
}
