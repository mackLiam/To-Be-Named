import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAccount } from '../hooks/useAccount';
import { usePicks } from '../hooks/usePicks';
import { useScanSessions } from '../hooks/useScans';
import type { Product } from '../lib/api';
import { canPlaceOrder } from '../lib/auth';
import { formatMoney } from '../lib/checkout';
import { DEFAULT_TEMPLATE } from '../lib/fitPreview';
import { guardColors, pickableParts } from '../lib/guardColors';
import { sampleGuard } from '../lib/guardGeometry';
import { newestOrderableSessionKey } from '../lib/library';
import { pickColor, rememberProduct } from '../lib/pickStore';
import { colors, sizing, spacing } from '../theme/tokens';
import { BackButton } from './BackButton';
import { Body } from './Body';
import { Button } from './Button';
import { ColorPicker } from './ColorPicker';
import { GuardGlyph } from './GuardGlyph';
import { Heading } from './Heading';
import { LegViewer } from './LegViewer';
import { Screen } from './Screen';
import { Segmented } from './Segmented';
import { Stage } from './Stage';

const VIEWS = [
  { id: 'photo', label: 'Photo' },
  { id: 'colors', label: 'Your colors' },
] as const;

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
  const picks = usePicks().picks[product.id];
  const parts = product.colorOptions;
  // The photo is one fixed pair of colors, so picks are shown on the 3D guard.
  const previews = product.drawable && pickableParts(parts).length > 0;
  const [view, setView] = useState<'photo' | 'colors'>(picks ? 'colors' : 'photo');
  useEffect(() => rememberProduct(product.id), [product.id]);
  return (
    <Screen
      onRefresh={onRefresh}
      refreshing={refreshing}
      footer={<NextStep product={product} />}
      stage={
        <Stage
          fraction={sizing.stageHome}
          header={back ? <BackButton surface="dark" /> : undefined}
          footer={
            previews ? <Segmented options={VIEWS} value={view} onChange={setView} /> : undefined
          }
        >
          {previews && view === 'colors' ? (
            <ColorPreview product={product} />
          ) : (
            <View style={[styles.fill, previews && styles.aboveSwitch]}>
              <ProductImage product={product} />
            </View>
          )}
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
        <View style={pickableParts(parts).length > 0 && styles.picker}>
          <ColorPicker
            parts={parts}
            picks={picks}
            onPick={(part, color) => {
              pickColor(product.id, part, color);
              setView('colors');
            }}
          />
        </View>
        <Body color={colors.textSecondary}>{product.description}</Body>
      </View>
    </Screen>
  );
}

function ColorPreview({ product }: { product: Product }) {
  const insets = useSafeAreaInsets();
  const picks = usePicks().picks[product.id];
  const paint = guardColors(product.colorOptions, picks);
  const legs = useMemo(() => ({ R: sampleGuard(DEFAULT_TEMPLATE) }), []);
  return (
    <View style={styles.fill}>
      <LegViewer
        legs={legs}
        focus="R"
        covered={{ top: insets.top, bottom: sizing.hitTarget + spacing.lg }}
        paint={paint}
        label="Your colors on a sample leg"
        fallback={
          <View style={styles.missing}>
            <GuardGlyph height={200} paint={paint} />
          </View>
        }
      />
    </View>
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
  picker: { marginVertical: spacing.md },
  fill: { flex: 1 },
  aboveSwitch: { paddingBottom: sizing.hitTarget + spacing.md },
  missing: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  tight: { padding: spacing.sm },
  image: { flex: 1, width: '100%', height: undefined },
});
