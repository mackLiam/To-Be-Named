import { usePathname, useRouter } from 'expo-router';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { AccessibilityInfo, AppState } from 'react-native';

import { listOrders } from '../lib/api';
import { cartStore } from '../lib/cartStore';
import { settleCart } from '../lib/settleCart';

export function useCart() {
  return useSyncExternalStore(cartStore.subscribe, cartStore.get, cartStore.get);
}

/** Looks, on start and whenever the app comes forward, whether the last payment
 * went through. Mounted once, in the root layout. */
export function useSettleCart(signedIn: boolean) {
  const router = useRouter();
  const pathname = useRef('');
  pathname.current = usePathname();
  useEffect(() => {
    if (!signedIn) return;
    const look = async () => {
      if (await settleCart(cartStore, listOrders)) {
        AccessibilityInfo.announceForAccessibility('Order placed.');
        if (pathname.current === '/cart') router.replace('/orders');
      }
    };
    void look();
    const events = AppState.addEventListener('change', (next) => {
      if (next === 'active') void look();
    });
    return () => events.remove();
  }, [signedIn, router]);
}
