import { MAX_CHECKOUT_ITEMS } from '@forms/shared/checkout';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  Platform,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle,
} from 'react-native';

import { BackButton } from '../src/components/BackButton';
import { Body } from '../src/components/Body';
import { Button } from '../src/components/Button';
import { CartLineRow } from '../src/components/CartLineRow';
import { ListGroup, ListRow } from '../src/components/List';
import { Screen } from '../src/components/Screen';
import { EmptyState, ErrorState, LoadingState } from '../src/components/StateView';
import { TextButton } from '../src/components/TextButton';
import { useAccount } from '../src/hooks/useAccount';
import { useCart } from '../src/hooks/useCart';
import { useCheckout } from '../src/hooks/useCheckout';
import { useProducts } from '../src/hooks/useProducts';
import { useScanSession, useScanSessions } from '../src/hooks/useScans';
import { canPlaceOrder } from '../src/lib/auth';
import {
  cartCount,
  cartScan,
  cartScans,
  cartStep,
  lineProblem,
  removeLine,
  restoreLine,
  type CartLine,
} from '../src/lib/cart';
import { cartStore } from '../src/lib/cartStore';
import { checkoutErrorMessage, formatMoney } from '../src/lib/checkout';
import { placementStore } from '../src/lib/placementStore';
import {
  formatSessionDate,
  isOldScan,
  LEG_LABEL,
  orderableLegs,
  sessionLegs,
  type Scan,
  type ScanSession,
} from '../src/lib/library';
import { colors, maxFontScale, sizing, spacing, typography } from '../src/theme/tokens';

function legWords(legs: readonly Scan[]): string {
  return legs.length === 1 && legs[0] ? `${LEG_LABEL[legs[0].leg]} only` : 'Left and right';
}

export default function CartScreen() {
  const router = useRouter();
  const wide = useWindowDimensions().width >= sizing.wideFrom;
  const { cart, loaded, checking } = useCart();
  const products = useProducts();
  const scans = useScanSessions();
  const chosen = cartScan(scans.sessions, cart.scanKey);
  const scan = useScanSession(chosen?.key ?? '');
  const { account } = useAccount();
  const checkout = useCheckout();
  const [removed, setRemoved] = useState<{ line: CartLine; at: number } | null>(null);

  // The offer changed while the app was open: fetch what is left of it.
  const { error } = checkout;
  const { reload: reloadProducts } = products;
  const { reload: reloadScans } = scans;
  useEffect(() => {
    if (error === 'color_unavailable' || error === 'product_unavailable') reloadProducts();
    if (error === 'scan_not_orderable') reloadScans();
  }, [error, reloadProducts, reloadScans]);

  const count = cartCount(cart);
  const top = (
    <View style={styles.back}>
      <BackButton />
    </View>
  );
  const undo = removed && (
    <View style={styles.undo} accessibilityLiveRegion="polite">
      <Body color={colors.textSecondary}>Removed.</Body>
      <TextButton
        onPress={() => {
          void cartStore.update((c) => restoreLine(c, removed.line, removed.at));
          setRemoved(null);
        }}
      >
        Undo
      </TextButton>
    </View>
  );

  if (count === 0) {
    return (
      <Screen head={top} title="Cart">
        {undo}
        {loaded ? (
          <EmptyState
            title="Your cart is empty"
            action={<Button onPress={() => router.navigate('/shop')}>Go to shop</Button>}
          />
        ) : (
          <LoadingState label="Loading your cart" />
        )}
      </Screen>
    );
  }
  if (products.data.length === 0) {
    return (
      <Screen head={top} title="Cart" onRefresh={reloadProducts} refreshing={false}>
        {products.error ? (
          <ErrorState
            title="Your cart did not load."
            line="Check your connection."
            onRetry={reloadProducts}
          />
        ) : products.loading ? (
          <LoadingState label="Loading your cart" />
        ) : (
          <EmptyState title="Nothing on sale right now" />
        )}
      </Screen>
    );
  }

  const rows = cart.lines.map((line) => {
    const product = products.data.find((candidate) => candidate.id === line.productId);
    return { line, product, problem: lineProblem(line, product) };
  });
  const legs = scan.session ? orderableLegs(scan.session, scan.measurements) : [];
  // Until a scan says otherwise, a set is a pair.
  const guards = legs.length || 2;
  const sold = rows.filter((row) => !row.problem);
  const total = sold.reduce(
    (sum, { line, product }) => sum + product!.priceCents * line.quantity * guards,
    0,
  );
  const printed = sold.reduce((sum, { line }) => sum + line.quantity * guards, 0);
  const step = cartStep({
    loading: scans.loading || scan.loading,
    checking,
    problems: sold.length < rows.length,
    legs: legs.length,
    measuring: scans.sessions.some((session) =>
      sessionLegs(session).some((leg) => leg.status === 'uploaded' || leg.status === 'processing'),
    ),
    member: canPlaceOrder(account),
  });
  const locked = checkout.busy || checking;

  function pay() {
    setRemoved(null);
    const items = cart.lines.map(({ productId, colors: picks, quantity }) => ({
      productId,
      colors: picks,
      quantity,
    }));
    void checkout.start(
      items.flatMap(({ quantity, ...item }) =>
        Array.from({ length: quantity }, () => ({
          ...item,
          legs,
          // As it sits on their legs now, which is what the product page shows.
          placement: placementStore.get()[item.productId],
        })),
      ),
      (orderId) => cartStore.update((c) => ({ ...c, paying: { orderId, items } })),
    );
  }

  const action = (
    <View style={styles.action}>
      {step === 'unavailable' && (
        <Body variant="bodySmall">Remove or change the guard marked above.</Body>
      )}
      {error && !checkout.busy && (
        <View accessibilityLiveRegion="polite" role="alert">
          <Body color={colors.danger}>{checkoutErrorMessage(error)}</Body>
        </View>
      )}
      {step === 'pay' && (
        <Body variant="caption" color={colors.textSecondary} style={styles.secure}>
          Secure payment with Stripe.
        </Body>
      )}
      {step === 'loading' && <Button busy>Loading your cart</Button>}
      {step === 'checking' && <Button busy>Checking your payment</Button>}
      {step === 'unavailable' && <Button disabled>Continue to payment</Button>}
      {step === 'measuring' && <Button disabled>Your scan is being measured</Button>}
      {step === 'scan' && <Button onPress={() => router.push('/capture')}>Scan your legs</Button>}
      {step === 'account' && (
        <Button onPress={() => router.navigate('/profile')}>Save your scans to order</Button>
      )}
      {step === 'pay' && (
        <Button busy={checkout.busy} onPress={pay}>
          {checkout.busy ? 'Opening payment' : 'Continue to payment'}
        </Button>
      )}
    </View>
  );

  const currency = (sold[0]?.product ?? products.data[0]!).currency;
  const summary = (
    <>
      <MadeFor
        sessions={cartScans(scans.sessions)}
        chosen={chosen}
        legs={legs}
        loading={step === 'loading'}
        locked={locked}
      />
      {chosen && isOldScan(chosen.createdAt) && (
        <View style={styles.old}>
          <Body variant="bodySmall" color={colors.textSecondary}>
            This scan is over 6 months old. If your legs have grown, scan them again.
          </Body>
          <TextButton onPress={() => router.push('/capture')}>Scan again</TextButton>
        </View>
      )}
      <View style={styles.total}>
        <View style={styles.totalRow} accessible>
          <Body color={colors.textSecondary}>
            {legs.length === 0
              ? 'Total for a pair'
              : `${printed} ${printed === 1 ? 'guard' : 'guards'}`}
          </Body>
          <Text maxFontSizeMultiplier={maxFontScale.h1} style={[typography.h1, styles.amount]}>
            {formatMoney(total, currency)}
          </Text>
        </View>
        {step === 'scan' && (
          <Body variant="caption" color={colors.textSecondary}>
            Scanning one leg only? You pay for one guard.
          </Body>
        )}
        {/* TODO(liam): a buyer paying for a custom item expects delivery time and
            the remake or returns policy here, before payment. Neither is
            decided, so nothing is shown; add one line each once they are. */}
      </View>
    </>
  );

  return (
    <Screen
      head={top}
      title="Cart"
      wide={wide}
      onRefresh={() => {
        reloadProducts();
        reloadScans();
      }}
      refreshing={products.loading}
      footer={wide ? undefined : action}
    >
      <View style={wide && styles.sideBySide}>
        <View style={wide && styles.lines}>
          {rows.map(({ line, product }, i) => (
            <View key={line.id}>
              {removed?.at === i && undo}
              <View style={i > 0 && styles.divider}>
                <CartLineRow
                  line={line}
                  product={product}
                  guards={guards}
                  full={count >= MAX_CHECKOUT_ITEMS}
                  locked={locked}
                  onChange={() => setRemoved(null)}
                  onRemove={() => {
                    setRemoved({ line, at: i });
                    void cartStore.update((c) => removeLine(c, line.id));
                  }}
                />
              </View>
            </View>
          ))}
          {removed && removed.at >= rows.length && undo}
          {count >= MAX_CHECKOUT_ITEMS && (
            <Body variant="caption" color={colors.textSecondary}>
              {`${MAX_CHECKOUT_ITEMS} is the most per order.`}
            </Body>
          )}
        </View>
        <View style={wide ? styles.side : styles.below}>
          {summary}
          {wide && action}
        </View>
      </View>
    </Screen>
  );
}

/** Which legs the whole cart is made for. */
function MadeFor({
  sessions,
  chosen,
  legs,
  loading,
  locked,
}: {
  sessions: readonly ScanSession[];
  chosen: ScanSession | null;
  legs: readonly Scan[];
  loading: boolean;
  locked: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (!chosen) {
    return (
      <ListGroup title="Made for">
        <ListRow
          label={loading ? 'Loading your scans' : 'No scan yet'}
          detail={loading ? undefined : 'Your guards are made from a scan of your legs.'}
        />
      </ListGroup>
    );
  }
  const several = sessions.length > 1 && !locked;
  if (!open || !several) {
    return (
      <ListGroup title="Made for">
        <ListRow
          label={`Scan from ${formatSessionDate(chosen.createdAt)}`}
          detail={legs.length > 0 ? legWords(legs) : undefined}
          icon={several ? 'chevron-down' : null}
          onPress={several ? () => setOpen(true) : undefined}
          accessibilityHint={several ? 'Shows your other scans' : undefined}
          accessibilityState={several ? { expanded: false } : undefined}
        />
      </ListGroup>
    );
  }
  return (
    <ListGroup title="Made for">
      {sessions.map((session) => {
        const selected = session.key === chosen.key;
        return (
          <ListRow
            key={session.key}
            label={`Scan from ${formatSessionDate(session.createdAt)}`}
            detail={legWords(sessionLegs(session).filter((leg) => leg.status === 'ready'))}
            icon={selected ? 'check-circle' : 'circle'}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            onPress={() => {
              void cartStore.update((c) => ({ ...c, scanKey: session.key }));
              setOpen(false);
            }}
          />
        );
      })}
    </ListGroup>
  );
}

const styles = StyleSheet.create({
  back: { marginTop: -spacing.md, marginBottom: spacing.lg },
  undo: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  divider: { borderTopWidth: 1, borderTopColor: colors.border },
  sideBySide: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.xl },
  lines: { flex: 1 },
  below: { marginTop: spacing.lg },
  side: {
    width: 360,
    paddingLeft: spacing.xl,
    borderLeftWidth: 1,
    borderLeftColor: colors.border,
    ...Platform.select({ web: { position: 'sticky', top: spacing.lg } as unknown as ViewStyle }),
  },
  old: { alignItems: 'flex-start', marginBottom: spacing.md },
  total: {
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: spacing.xs,
  },
  totalRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    gap: spacing.sm,
  },
  amount: { color: colors.textPrimary },
  action: { gap: spacing.sm, marginTop: spacing.md },
  secure: { textAlign: 'center' },
});
