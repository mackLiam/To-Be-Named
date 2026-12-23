import * as Linking from 'expo-linking';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef } from 'react';
import { StyleSheet, View } from 'react-native';

import { Body } from '../../src/components/Body';
import { Button } from '../../src/components/Button';
import { Heading } from '../../src/components/Heading';
import { Screen } from '../../src/components/Screen';
import { EmptyState, ErrorState, LoadingState } from '../../src/components/StateView';
import { useCart } from '../../src/hooks/useCart';
import { useOrders } from '../../src/hooks/useOrders';
import { useProducts } from '../../src/hooks/useProducts';
import { orderAgain } from '../../src/lib/cart';
import { cartStore } from '../../src/lib/cartStore';
import { formatMoney } from '../../src/lib/checkout';
import type { Order } from '../../src/lib/api';
import { needsOutline } from '../../src/lib/guardColors';
import { formatSessionDate } from '../../src/lib/library';
import { ORDER_PROGRESS, ORDER_STEPS, orderReference, trackingUrl } from '../../src/lib/orders';
import { listView } from '../../src/lib/uiState';
import { colors, fontFamily, radius, spacing } from '../../src/theme/tokens';

export default function OrdersScreen() {
  const router = useRouter();
  const { data: orders, loading, error, reload } = useOrders();
  const products = useProducts().data;
  const { cart } = useCart();
  // The first focus is the mount, which already fetches; later focuses
  // (back from the Stripe page in the browser) refetch.
  const focusedBefore = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (focusedBefore.current) {
        reload();
      }
      focusedBefore.current = true;
    }, [reload]),
  );

  const view = listView({ loading, error, count: orders.length });

  return (
    <Screen title="Orders" onRefresh={reload} refreshing={loading && orders.length > 0}>
      {view === 'loading' && <LoadingState label="Loading your orders" />}

      {view === 'error' && (
        <ErrorState
          title="Your orders did not load."
          line="Check your connection."
          onRetry={reload}
        />
      )}

      {view === 'empty' && (
        <EmptyState
          title="No orders yet"
          action={
            <Button variant="outline" onPress={() => router.navigate('/shop')}>
              Go to shop
            </Button>
          }
        />
      )}

      {orders.map((order, i) => (
        <OrderBlock
          key={order.id}
          order={order}
          first={i === 0}
          onAgain={
            orderAgain(cart, order, products)
              ? () => {
                  void cartStore.update((c) => orderAgain(c, order, products) ?? c);
                  router.push('/cart');
                }
              : undefined
          }
        />
      ))}
    </Screen>
  );
}

function OrderBlock({
  order,
  first,
  onAgain,
}: {
  order: Order;
  first: boolean;
  /** Absent when this guard cannot be bought again. */
  onAgain?: () => void;
}) {
  const { sentence, done } = ORDER_PROGRESS[order.status];
  const url = trackingUrl(order.trackingCarrier, order.trackingNumber);
  return (
    <View style={[styles.order, !first && styles.divider]}>
      <View style={styles.top}>
        <Heading level="h3" style={styles.name}>
          {order.productName}
        </Heading>
        {order.totalCents !== null && (
          <Body variant="bodyStrong">{formatMoney(order.totalCents, order.currency)}</Body>
        )}
      </View>
      <Body variant="bodySmall" color={colors.textSecondary}>
        Ordered {formatSessionDate(order.createdAt)}, {orderReference(order.id)}
      </Body>
      {order.colors.length > 0 && (
        <View style={styles.colors}>
          {order.colors.map((color) => (
            <View key={color.part} style={styles.color}>
              <View
                style={[
                  styles.chip,
                  { backgroundColor: color.hex },
                  needsOutline(color.hex) && styles.chipOutline,
                ]}
              />
              <Body variant="bodySmall">{`${color.part_name}: ${color.color_name}`}</Body>
            </View>
          ))}
        </View>
      )}
      {done === null ? (
        <Body variant="bodyStrong" style={styles.sentence}>
          {sentence}
        </Body>
      ) : (
        <Progress sentence={sentence} done={done} />
      )}
      {url ? (
        <Button
          variant="outline"
          style={styles.track}
          onPress={() => void Linking.openURL(url)}
          accessibilityHint="Opens the carrier's site"
        >
          Track package
        </Button>
      ) : (
        order.trackingNumber && (
          <Body variant="bodySmall" color={colors.textSecondary}>
            {[order.trackingCarrier, order.trackingNumber].filter(Boolean).join(' ')}
          </Body>
        )
      )}
      {onAgain && (
        <Button variant="outline" style={styles.track} onPress={onAgain}>
          Order again
        </Button>
      )}
    </View>
  );
}

function Progress({ sentence, done }: { sentence: string; done: number }) {
  return (
    <View
      accessible
      accessibilityLabel={`${sentence}, step ${done} of ${ORDER_STEPS.length}`}
      style={styles.progress}
    >
      <Body variant="bodyStrong">{sentence}</Body>
      <View style={styles.steps}>
        {ORDER_STEPS.map((step, i) => (
          <View key={step} style={styles.step}>
            <View style={[styles.bar, i < done && styles.barDone]} />
            <Body
              variant="caption"
              color={i === done - 1 ? colors.textPrimary : colors.textSecondary}
              style={i === done - 1 ? styles.current : undefined}
            >
              {step}
            </Body>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  order: { gap: spacing.xs, paddingBottom: spacing.lg },
  divider: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: spacing.lg },
  top: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.md },
  name: { flex: 1 },
  colors: { flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.md, rowGap: spacing.xs },
  color: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  chip: { width: 16, height: 16, borderRadius: radius / 2 },
  chipOutline: { borderWidth: 1, borderColor: colors.neutral[500] },
  sentence: { marginTop: spacing.sm },
  progress: { marginTop: spacing.md, gap: spacing.sm },
  steps: { flexDirection: 'row', gap: spacing.xs },
  step: { flex: 1, gap: spacing.xs },
  bar: { height: 6, backgroundColor: colors.border },
  barDone: { backgroundColor: colors.surfaceDark },
  current: { fontFamily: fontFamily.bodyBold },
  track: { marginTop: spacing.md },
});
