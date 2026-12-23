import { useRouter } from 'expo-router';
import { Image, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAccount } from '../hooks/useAccount';
import { useScanSessions } from '../hooks/useScans';
import type { Product } from '../lib/api';
import { canPlaceOrder } from '../lib/auth';
import { formatMoney } from '../lib/checkout';
import { newestOrderableSessionKey } from '../lib/library';
import { colors, sizing, spacing } from '../theme/tokens';
import { BackButton } from './BackButton';
import { Body } from './Body';
import { Button } from './Button';
import { GuardGlyph } from './GuardGlyph';
import { Heading } from './Heading';
import { Screen } from './Screen';
import { Stage } from './Stage';

/** One guard and the one next step toward buying it. Also the whole Shop
 * tab while there is a single product. */
export function ProductDetail({
  product,
  back = false,
  onRefresh,
  refreshing,
}: {
  product: Product;
  back?: boolean;
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  return (
    <Screen
      onRefresh={onRefresh}
      refreshing={refreshing}
      footer={<NextStep product={product} />}
      stage={
        <Stage
          fraction={sizing.stageHome}
          header={back ? <BackButton surface="dark" /> : undefined}
        >
          <ProductImage product={product} />
        </Stage>
      }
    >
      <View style={styles.text}>
        <Heading level="h1">{product.name}</Heading>
        <View style={styles.price}>
          <Heading level="h3">{formatMoney(product.priceCents, product.currency)}</Heading>
          <Body variant="bodySmall" color={colors.textSecondary}>
            per guard
          </Body>
        </View>
        <Body color={colors.textSecondary}>{product.description}</Body>
      </View>
    </Screen>
  );
}

/** Fills its box. A cutout is shown whole on the dark stage; an uploaded photo has
 * its own background, so it covers. With neither, only an outline: a buyer is
 * never shown a picture of a different guard. */
export function ProductImage({ product, inset = true }: { product: Product; inset?: boolean }) {
  const insets = useSafeAreaInsets();
  if (!product.image) {
    return (
      <View style={styles.missing}>
        <GuardGlyph height={inset ? 160 : 56} hollow />
      </View>
    );
  }
  return (
    <View
      style={[
        styles.fill,
        product.cutout &&
          (inset
            ? { paddingTop: insets.top + spacing.lg, paddingBottom: spacing.xl }
            : styles.tight),
      ]}
    >
      <Image
        accessibilityIgnoresInvertColors
        accessibilityLabel={product.imageAlt ?? product.name}
        source={product.image}
        resizeMode={product.cutout ? 'contain' : 'cover'}
        style={styles.image}
      />
    </View>
  );
}

function NextStep({ product }: { product: Product }) {
  const router = useRouter();
  const { account } = useAccount();
  const { sessions, loading } = useScanSessions();
  const orderFrom = newestOrderableSessionKey(sessions);

  if (!product.purchasable) {
    return <Button disabled>Coming soon</Button>;
  }
  if (!canPlaceOrder(account)) {
    return <Button onPress={() => router.navigate('/profile')}>Save your scans to order</Button>;
  }
  if (!orderFrom) {
    // Held while loading, so a returning customer is never told to scan again.
    return (
      <Button busy={loading} onPress={() => router.navigate('/')}>
        {loading ? 'Loading your scans' : 'Scan your legs'}
      </Button>
    );
  }
  return (
    <Button
      onPress={() =>
        router.push({ pathname: '/order/[key]', params: { key: orderFrom, product: product.id } })
      }
    >
      Order
    </Button>
  );
}

const styles = StyleSheet.create({
  text: { gap: spacing.sm },
  price: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  fill: { flex: 1 },
  missing: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  tight: { padding: spacing.sm },
  image: { flex: 1, width: '100%', height: undefined },
});
