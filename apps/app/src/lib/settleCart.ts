import type { Order } from './api';
import { settlePaid } from './cart';
import type { createCartStore } from './cartStore';

/** Stripe tells the server a moment after it tells the customer. */
const WAITS_MS = [0, 2000, 2000];

/**
 * Empties the cart of what was paid for, once the server says so: never because
 * the payment page opened or a return link was followed. True when it did.
 */
export async function settleCart(
  store: ReturnType<typeof createCartStore>,
  listOrders: () => Promise<Order[]>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
): Promise<boolean> {
  await store.ready;
  const orderId = store.get().cart.paying?.orderId;
  if (!orderId || store.get().checking) {
    return false;
  }
  store.setChecking(true);
  try {
    for (const ms of WAITS_MS) {
      await wait(ms);
      const order = (await listOrders()).find((candidate) => candidate.id === orderId);
      if (order?.status === 'pending_payment') {
        continue;
      }
      const paid = order !== undefined && order.status !== 'cancelled';
      await store.update((cart) =>
        cart.paying?.orderId !== orderId
          ? cart
          : paid
            ? settlePaid(cart)
            : { ...cart, paying: null },
      );
      return paid;
    }
  } catch {
    // Offline: asked again the next time the app comes forward.
  } finally {
    store.setChecking(false);
  }
  return false;
}
