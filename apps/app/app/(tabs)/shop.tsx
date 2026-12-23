import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { Body } from '../../src/components/Body';
import { CartButton } from '../../src/components/CartButton';
import { Heading } from '../../src/components/Heading';
import { ProductDetail, ProductImage } from '../../src/components/ProductDetail';
import { Screen } from '../../src/components/Screen';
import { EmptyState, ErrorState, LoadingState } from '../../src/components/StateView';
import { useProducts } from '../../src/hooks/useProducts';
import type { Product } from '../../src/lib/api';
import { orderableFirst } from '../../src/lib/catalog';
import { priceLine } from '../../src/lib/checkout';
import { needsOutline, pickableParts } from '../../src/lib/guardColors';
import { listView } from '../../src/lib/uiState';
import { colors, radius, sizing, spacing } from '../../src/theme/tokens';

const DOTS = 5;

export default function ShopScreen() {
  const { data, loading, error, reload } = useProducts();
  const wide = useWindowDimensions().width >= sizing.wideFrom;
  const products = orderableFirst(data);
  const view = listView({ loading, error, count: products.length });
  const [lead, ...rest] = products;
  const refreshing = loading && products.length > 0;

  if (!lead) {
    return (
      <Screen title="Shop" titleAction={<CartButton />} onRefresh={reload} refreshing={false}>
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

  // On a wide window the first guard stands beside the next four.
  const beside = wide ? rest.slice(0, 4) : rest;
  const below = wide ? rest.slice(4) : [];
  return (
    <Screen
      title="Shop"
      titleAction={<CartButton />}
      wide
      onRefresh={reload}
      refreshing={refreshing}
    >
      <View style={[styles.sections, wide && styles.sideBySide]}>
        <View style={wide && styles.half}>
          <Tile product={lead} lead />
        </View>
        <View style={[styles.grid, wide && styles.half]}>
          {beside.map((product) => (
            <View key={product.id} style={styles.two}>
              <Tile product={product} />
            </View>
          ))}
        </View>
      </View>
      {below.length > 0 && (
        <View style={[styles.grid, styles.below]}>
          {below.map((product) => (
            <View key={product.id} style={styles.four}>
              <Tile product={product} />
            </View>
          ))}
        </View>
      )}
    </Screen>
  );
}

function Tile({ product, lead = false }: { product: Product; lead?: boolean }) {
  const router = useRouter();
  const swatches = pickableParts(product.colorOptions)[0]?.colors ?? [];
  const price = priceLine(product);
  return (
    <Pressable
      onPress={() => router.push({ pathname: '/product/[id]', params: { id: product.id } })}
      accessibilityRole="button"
      accessibilityLabel={[
        product.name,
        price,
        ...(swatches.length > 0 ? [`${swatches.length} colors`] : []),
      ].join(', ')}
      style={({ pressed }) => pressed && styles.pressed}
    >
      <View style={[styles.picture, lead && styles.leadPicture]}>
        <ProductImage product={product} place="tile" />
      </View>
      <View style={styles.words}>
        {lead ? (
          <Heading level="h3">{product.name}</Heading>
        ) : (
          <Body variant="bodyStrong">{product.name}</Body>
        )}
        <Body variant="bodySmall" color={colors.textSecondary}>
          {lead && product.purchasable ? `${price} per guard` : price}
        </Body>
        {swatches.length > 0 && (
          <View style={styles.dots}>
            {swatches.slice(0, DOTS).map((color) => (
              <View
                key={color.id}
                style={[
                  styles.dot,
                  { backgroundColor: color.hex },
                  needsOutline(color.hex) && styles.outline,
                ]}
              />
            ))}
            {swatches.length > DOTS && (
              <Body variant="caption" color={colors.textSecondary}>
                {`+${swatches.length - DOTS}`}
              </Body>
            )}
          </View>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  sections: { gap: spacing.lg },
  sideBySide: { flexDirection: 'row', alignItems: 'flex-start' },
  half: { flex: 1 },
  // Half the column gap on each side of a tile, taken back at the grid's edges.
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginHorizontal: -spacing.md / 2,
    rowGap: spacing.lg,
  },
  below: { marginTop: spacing.lg },
  two: { width: '50%', paddingHorizontal: spacing.md / 2 },
  four: { width: '25%', paddingHorizontal: spacing.md / 2 },
  pressed: { opacity: 0.6 },
  picture: {
    aspectRatio: 4 / 5,
    borderRadius: radius,
    overflow: 'hidden',
    backgroundColor: colors.surfaceMuted,
  },
  leadPicture: { aspectRatio: 1 },
  words: { marginTop: spacing.sm, gap: spacing.xs },
  dots: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  dot: { width: 12, height: 12, borderRadius: radius / 2 },
  outline: { borderWidth: 1, borderColor: colors.neutral[500] },
});
