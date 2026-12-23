import { Feather } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { colorsLabel, orderColors, resolvePicks } from '@forms/shared/colors';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { BackButton } from '../../src/components/BackButton';
import { Body } from '../../src/components/Body';
import { Button } from '../../src/components/Button';
import { ColorPicker } from '../../src/components/ColorPicker';
import { GuardGlyph } from '../../src/components/GuardGlyph';
import { Heading } from '../../src/components/Heading';
import { ProductImage } from '../../src/components/ProductDetail';
import { Screen } from '../../src/components/Screen';
import { EmptyState, ErrorState, LoadingState } from '../../src/components/StateView';
import { useAccount } from '../../src/hooks/useAccount';
import { useCheckout } from '../../src/hooks/useCheckout';
import { usePicks } from '../../src/hooks/usePicks';
import { useProducts } from '../../src/hooks/useProducts';
import { useScanSession } from '../../src/hooks/useScans';
import type { Product } from '../../src/lib/api';
import { canPlaceOrder } from '../../src/lib/auth';
import { checkoutErrorMessage, formatMoney, orderTotalCents } from '../../src/lib/checkout';
import { guardColors, pickableParts } from '../../src/lib/guardColors';
import { LEG_LABEL, orderableLegs } from '../../src/lib/library';
import { pickColor } from '../../src/lib/pickStore';
import { listView } from '../../src/lib/uiState';
import { colors, maxFontScale, radius, sizing, spacing, typography } from '../../src/theme/tokens';

export default function OrderScreen() {
  const router = useRouter();
  // product: preselected when arriving from the Shop.
  const { key, product: productParam } = useLocalSearchParams<{ key: string; product?: string }>();
  const scan = useScanSession(key ?? '');
  const products = useProducts();
  const { account } = useAccount();
  const checkout = useCheckout();
  const [pickedId, setPickedId] = useState<string | null>(productParam ?? null);
  const { picks: allPicks, lastProductId } = usePicks();

  // The offer changed while the app was open: fetch what is left to pick from.
  const colorGone = checkout.error === 'color_unavailable';
  const reloadProducts = products.reload;
  useEffect(() => {
    if (colorGone) reloadProducts();
  }, [colorGone, reloadProducts]);

  const legs = scan.session ? orderableLegs(scan.session, scan.measurements) : [];

  if (!scan.session || (legs.length === 0 && scan.loading)) {
    return (
      <Screen onRefresh={scan.reload} refreshing={false}>
        <Top />
        {scan.loading ? (
          <LoadingState label="Loading this scan" />
        ) : scan.error ? (
          <ErrorState
            title="This scan did not load."
            line="Check your connection."
            onRetry={scan.reload}
          />
        ) : (
          <EmptyState title="Scan not found" line="It may have been deleted." />
        )}
      </Screen>
    );
  }

  const sessionKey = scan.session.key;
  const backToScan = () => router.navigate(`/scan/${sessionKey}`);

  if (legs.length === 0) {
    return (
      <Screen
        onRefresh={scan.reload}
        refreshing={scan.loading}
        footer={
          <Button variant="outline" onPress={backToScan}>
            Back to the scan
          </Button>
        }
      >
        <Top />
        <EmptyState title="Nothing to order yet" line="Your legs are still being measured." />
      </Screen>
    );
  }

  const legLine = legs.length === 1 && legs[0] ? LEG_LABEL[legs[0].leg] : 'Left and right';
  // The server refuses unpurchasable products; the picker never offers them.
  const options = products.data.filter((candidate) => candidate.purchasable);
  const product: Product | undefined =
    options.find((candidate) => candidate.id === (pickedId ?? lastProductId)) ?? options[0];
  const parts = product?.colorOptions ?? [];
  const picks = resolvePicks(parts, product && allPicks[product.id]);
  const colorLine = colorsLabel(orderColors(parts, picks));
  // From a product the colors were just chosen, and going back changes them.
  const pickHere = pickableParts(parts).length > 0 && (!productParam || colorGone);

  const member = canPlaceOrder(account);
  const productsView = listView({
    loading: products.loading,
    error: products.error,
    count: options.length,
  });
  const footer = product ? (
    member ? (
      <>
        {checkout.error && (
          <View accessibilityLiveRegion="polite" role="alert">
            <Body color={colors.danger}>{checkoutErrorMessage(checkout.error)}</Body>
          </View>
        )}
        <Body variant="caption" color={colors.textSecondary} style={styles.secure}>
          Secure payment with Stripe.
        </Body>
        <Button
          busy={checkout.busy}
          onPress={() => checkout.start({ productId: product.id, legs, colors: picks })}
        >
          {checkout.busy ? 'Opening payment' : 'Continue to payment'}
        </Button>
      </>
    ) : (
      <Button onPress={() => router.navigate('/profile')}>Save your scans to order</Button>
    )
  ) : undefined;

  return (
    <Screen onRefresh={products.reload} refreshing={products.loading} footer={footer}>
      <Top />
      <Heading level="h1" style={styles.title}>
        {legs.length === 1 ? 'Your guard' : 'Your pair'}
      </Heading>
      {product && (
        <View style={styles.summary}>
          <View style={styles.tile}>
            {product.drawable && parts.length > 0 ? (
              <View style={styles.glyph}>
                <GuardGlyph height={88} paint={guardColors(parts, picks)} />
              </View>
            ) : (
              <ProductImage product={product} inset={false} />
            )}
          </View>
          <View style={styles.summaryText}>
            <Heading level="h3">{product.name}</Heading>
            <Body variant="bodySmall" color={colors.textSecondary}>
              {legLine}, made from your scan
            </Body>
            {colorLine !== '' && <Body variant="bodySmall">{colorLine}</Body>}
          </View>
        </View>
      )}

      {productsView === 'loading' && <LoadingState label="Loading guards" />}
      {productsView === 'error' && (
        <ErrorState
          title="Guards did not load."
          line="Check your connection."
          onRetry={products.reload}
        />
      )}
      {productsView === 'empty' && <EmptyState title="Nothing on sale right now" />}
      {/* Coming from a product, the choice is already made. */}
      {!productParam && options.length > 1 && (
        <View accessibilityRole="radiogroup" style={styles.options}>
          {options.map((option) => {
            const selected = option.id === product?.id;
            return (
              <Pressable
                key={option.id}
                onPress={() => setPickedId(option.id)}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                style={({ pressed }) => [
                  styles.option,
                  selected && styles.optionSelected,
                  pressed && !selected && styles.optionPressed,
                ]}
              >
                <View style={styles.optionHeader}>
                  {/* Shape, not only border color, marks the pick. */}
                  <Feather
                    name={selected ? 'check-circle' : 'circle'}
                    size={22}
                    color={colors.textPrimary}
                    accessibilityElementsHidden
                    importantForAccessibility="no"
                  />
                  <Text
                    maxFontSizeMultiplier={maxFontScale.h3}
                    style={[typography.h3, styles.optionName]}
                  >
                    {option.name}
                  </Text>
                  <Body variant="bodyStrong">
                    {formatMoney(option.priceCents, option.currency)}
                  </Body>
                </View>
                <Body variant="bodySmall" color={colors.textSecondary}>
                  {option.description}
                </Body>
              </Pressable>
            );
          })}
        </View>
      )}

      {product && pickHere && (
        <View style={styles.picker}>
          <ColorPicker
            parts={parts}
            picks={picks}
            onPick={(part, color) => pickColor(product.id, part, color)}
          />
        </View>
      )}

      {product && (
        <View style={styles.total}>
          <View style={styles.totalRow} accessible>
            <Body color={colors.textSecondary}>
              {`${legs.length} ${legs.length === 1 ? 'guard' : 'guards'} x ${formatMoney(product.priceCents, product.currency)}`}
            </Body>
            <Text maxFontSizeMultiplier={maxFontScale.h1} style={[typography.h1, styles.amount]}>
              {formatMoney(orderTotalCents(product.priceCents, legs.length), product.currency)}
            </Text>
          </View>
          {!member && (
            <Body variant="caption" color={colors.textSecondary}>
              Ordering needs an account.
            </Body>
          )}
          {/* TODO(liam): a buyer paying for a custom item expects delivery time and
              the remake or returns policy here, before payment. Neither is
              decided, so nothing is shown; add one line each once they are. */}
        </View>
      )}
    </Screen>
  );
}

function Top() {
  return (
    <View style={styles.top}>
      <BackButton />
    </View>
  );
}

const styles = StyleSheet.create({
  top: { marginTop: -spacing.md, marginBottom: spacing.lg },
  title: { marginBottom: spacing.lg },
  secure: { textAlign: 'center', marginBottom: spacing.xs },
  summary: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  tile: {
    width: 96,
    height: 116,
    borderRadius: radius,
    overflow: 'hidden',
    backgroundColor: colors.surfaceDark,
  },
  glyph: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  picker: { marginTop: spacing.lg },
  summaryText: { flex: 1, gap: spacing.xs },
  options: {
    marginTop: spacing.lg,
    gap: spacing.sm,
  },
  option: {
    minHeight: sizing.control,
    borderWidth: 2,
    borderColor: colors.border,
    borderRadius: radius,
    padding: spacing.md,
    gap: spacing.xs,
  },
  optionSelected: {
    borderColor: colors.textPrimary,
    backgroundColor: colors.surfaceMuted,
  },
  optionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  optionPressed: {
    backgroundColor: colors.surfaceMuted,
  },
  optionName: {
    flex: 1,
    color: colors.textPrimary,
  },
  total: {
    marginTop: spacing.lg,
    paddingTop: spacing.lg,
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
  amount: {
    color: colors.textPrimary,
  },
});
