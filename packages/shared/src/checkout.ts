/** Guards or pairs in one payment. The app's cart and the checkout endpoint both
 * hold to it, as does orders.checkout_size (migration 0030). */
export const MAX_CHECKOUT_ITEMS = 6;
