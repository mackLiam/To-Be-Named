import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { Body } from '../../src/components/Body';
import { Heading } from '../../src/components/Heading';
import { ProductDetail, ProductImage } from '../../src/components/ProductDetail';
import { Screen } from '../../src/components/Screen';
import { Stage } from '../../src/components/Stage';
import { EmptyState, ErrorState, LoadingState } from '../../src/components/StateView';
import { useProducts } from '../../src/hooks/useProducts';
import type { Product } from '../../src/lib/api';
import { formatMoney } from '../../src/lib/checkout';
import { listView } from '../../src/lib/uiState';
import { colors, radius, spacing } from '../../src/theme/tokens';

const LEAD_HEIGHT = 380;

export default function ShopScreen() {
  const { data: products, loading, error, reload } = useProducts();
  const router = useRouter();
  const view = listView({ loading, error, count: products.length });
  const [lead, ...rest] = products;
  const refreshing = loading && products.length > 0;

  if (!lead) {
    return (
      <Screen title="Shop" onRefresh={reload} refreshing={false}>
        {view === 'loading' && <LoadingState label="Loading guards" />}
        {view === 'error' && (
          <ErrorState
            title="The shop did not load."
            line="Check your connection."
            onRetry={reload}
          />
        )}
        {view === 'empty' && <EmptyState title="Nothing on sale right now" />}
      </Screen>
    );
  }
  if (rest.length === 0) {
    return <ProductDetail product={lead} onRefresh={reload} refreshing={refreshing} />;
  }

  const open = (product: Product) =>
    router.push({ pathname: '/product/[id]', params: { id: product.id } });

  return (
    <Screen
      onRefresh={reload}
      refreshing={refreshing}
      stage={
        <Pressable
          onPress={() => open(lead)}
          accessibilityRole="button"
          accessibilityLabel={`${lead.name}, ${priceLine(lead)}`}
        >
          <Stage height={LEAD_HEIGHT}>
            <View style={styles.leadImage}>
              <ProductImage product={lead} />
            </View>
            <View style={styles.leadText}>
              <Heading level="h1" color={colors.onDark} style={styles.fill}>
                {lead.name}
              </Heading>
              <Heading level="h3" color={colors.onDark}>
                {priceLine(lead)}
              </Heading>
            </View>
          </Stage>
        </Pressable>
      }
    >
      {rest.map((product, i) => (
        <Pressable
          key={product.id}
          onPress={() => open(product)}
          accessibilityRole="button"
          accessibilityLabel={`${product.name}, ${priceLine(product)}`}
          style={({ pressed }) => [styles.row, i > 0 && styles.divider, pressed && styles.pressed]}
        >
          <View style={styles.tile}>
            <ProductImage product={product} inset={false} />
          </View>
          <View style={styles.rowText}>
            <Heading level="h3">{product.name}</Heading>
            <Body color={colors.textSecondary}>{priceLine(product)}</Body>
          </View>
          <Feather name="chevron-right" size={20} color={colors.textSecondary} />
        </Pressable>
      ))}
    </Screen>
  );
}

function priceLine(product: Product): string {
  return product.availability === 'coming_soon'
    ? 'Coming soon'
    : formatMoney(product.priceCents, product.currency);
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  leadImage: { flex: 1 },
  // Below the picture, never on it: an uploaded photo can be any color.
  leadText: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
  },
  divider: { borderTopWidth: 1, borderTopColor: colors.border },
  pressed: { opacity: 0.6 },
  tile: {
    width: 112,
    height: 136,
    borderRadius: radius,
    overflow: 'hidden',
    backgroundColor: colors.surfaceDark,
  },
  rowText: { flex: 1, gap: spacing.xs },
});
