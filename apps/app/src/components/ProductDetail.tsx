import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAccount } from '../hooks/useAccount';
import { usePicks } from '../hooks/usePicks';
import { useScanSession, useScanSessions, useSessionLegs } from '../hooks/useScans';
import { useWornGuard } from '../hooks/useWornGuard';
import type { Product } from '../lib/api';
import { canPlaceOrder } from '../lib/auth';
import { priceLine } from '../lib/checkout';
import { pickableParts } from '../lib/guardColors';
import { plainLeg } from '../lib/guardGeometry';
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
import type { Legs } from './LegViewerScene';
import { Screen } from './Screen';
import { Segmented } from './Segmented';
import { Stage } from './Stage';

type View3D = 'photo' | 'leg';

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
  const mine = useMyLegs();
  // The photo is one fixed set of colors, so picks are shown on the 3D guard.
  const previews = product.drawable && (mine.legs !== null || pickableParts(parts).length > 0);
  // Decided once: after that only the customer changes what they are looking at.
  const [view, setView] = useState<View3D | null>(picks ? 'leg' : null);
  const settled = view ?? (mine.loading ? null : mine.legs ? 'leg' : 'photo');
  useEffect(() => {
    if (view === null && settled !== null) setView(settled);
  }, [view, settled]);
  const showing: View3D = previews ? (settled ?? 'photo') : 'photo';
  const leg = { id: 'leg', label: mine.legs ? 'On your legs' : 'Your colors' } as const;
  const photo = { id: 'photo', label: 'Photo' } as const;
  const views = mine.legs ? [leg, photo] : [photo, leg];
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
            previews ? <Segmented options={views} value={showing} onChange={setView} /> : undefined
          }
        >
          {previews && showing === 'leg' ? (
            <LegPreview product={product} legs={mine.legs} />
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
          <Heading level="h3">{priceLine(product)}</Heading>
          {product.purchasable && (
            <Body variant="bodySmall" color={colors.textSecondary}>
              per guard
            </Body>
          )}
        </View>
        <View style={pickableParts(parts).length > 0 && styles.picker}>
          <ColorPicker
            parts={parts}
            picks={picks}
            onPick={(part, color) => {
              pickColor(product.id, part, color);
              setView('leg');
            }}
          />
        </View>
        <Body color={colors.textSecondary}>{product.description}</Body>
      </View>
    </Screen>
  );
}

/** The customer's own legs from their newest finished scan, or null. */
function useMyLegs() {
  const { sessions, loading } = useScanSessions();
  const mine = useScanSession(newestOrderableSessionKey(sessions) ?? '');
  const legs = useSessionLegs(mine);
  return { legs: legs.L || legs.R ? legs : null, loading: loading || mine.loading };
}

function LegPreview({ product, legs }: { product: Product; legs: Legs | null }) {
  const insets = useSafeAreaInsets();
  const products = useMemo(() => [product], [product]);
  const { design, paint } = useWornGuard(products, product);
  const sample = useMemo(() => ({ R: plainLeg() }), []);
  const shown: Legs = legs ?? sample;
  const focus = shown.L && shown.R ? 'both' : shown.L ? 'L' : 'R';
  return (
    <View style={styles.fill}>
      <LegViewer
        legs={shown}
        focus={focus}
        design={design}
        covered={{ top: insets.top, bottom: sizing.hitTarget + spacing.lg }}
        paint={paint}
        label={legs ? `${product.name} on your legs` : `${product.name} on a sample leg`}
        fallback={<ProductImage product={product} />}
      />
    </View>
  );
}

/** Fills its box. A cutout is shown whole on the dark stage; an uploaded photo has
 * its own background, so it covers. With neither, only an outline: a buyer is
 * never shown a picture of a different guard. */
export function ProductImage({
  product,
  place = 'stage',
}: {
  product: Product;
  place?: 'stage' | 'tile';
}) {
  const inset = place === 'stage';
  const insets = useSafeAreaInsets();
  if (!product.image) {
    return (
      <View style={styles.missing}>
        <GuardGlyph height={inset ? 160 : 88} hollow />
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
  tight: { padding: spacing.md },
  image: { flex: 1, width: '100%', height: undefined },
});
