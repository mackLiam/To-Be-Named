import { MAX_CHECKOUT_ITEMS } from '@forms/shared/checkout';
import { resolvePicks } from '@forms/shared/colors';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useCart } from '../hooks/useCart';
import { usePicks } from '../hooks/usePicks';
import { usePlacement } from '../hooks/usePlacement';
import { useScanSession, useScanSessions, useSessionLegs } from '../hooks/useScans';
import { useWornGuard } from '../hooks/useWornGuard';
import type { Product } from '../lib/api';
import { addToCart, cartCount, cartScan } from '../lib/cart';
import { cartStore } from '../lib/cartStore';
import { priceLine } from '../lib/checkout';
import { pickableParts } from '../lib/guardColors';
import { plainLeg } from '../lib/guardGeometry';
import { pickColor } from '../lib/pickStore';
import { AS_DESIGNED, isAsDesigned } from '../lib/placement';
import { placementStore } from '../lib/placementStore';
import { colors, sizing, spacing } from '../theme/tokens';
import { BackButton } from './BackButton';
import { Body } from './Body';
import { Button } from './Button';
import { CartButton } from './CartButton';
import { ColorPicker } from './ColorPicker';
import { GuardGlyph } from './GuardGlyph';
import { Heading } from './Heading';
import { LegViewer } from './LegViewer';
import type { Legs } from './LegViewerScene';
import { Screen } from './Screen';
import { Segmented } from './Segmented';
import { SizeStepper } from './SizeStepper';
import { Stage } from './Stage';
import { TextButton } from './TextButton';

type PictureId = 'guard' | 'leg' | 'photo';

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
  const placement = usePlacement(product.id);
  const [adjusting, setAdjusting] = useState(false);
  // Decided once: after that only the customer changes what they are looking at.
  const [view, setView] = useState<PictureId | null>(null);
  const settled = view ?? (mine.loading ? null : mine.legs ? 'leg' : 'guard');
  useEffect(() => {
    if (view === null && settled !== null) setView(settled);
  }, [view, settled]);
  const showing: PictureId = product.drawable ? (settled ?? 'guard') : 'photo';
  const guard = { id: 'guard', label: 'Guard' } as const;
  const leg = { id: 'leg', label: mine.legs ? 'On your legs' : 'On a leg' } as const;
  // A cutout is only a picture of the 3D guard; an uploaded photo shows a real one.
  const photo = product.image && !product.cutout ? [{ id: 'photo', label: 'Photo' } as const] : [];
  const views = [...(mine.legs ? [leg, guard] : [guard, leg]), ...photo];
  return (
    <Screen
      onRefresh={adjusting ? undefined : onRefresh}
      refreshing={refreshing}
      footer={
        adjusting ? (
          <Button onPress={() => setAdjusting(false)}>Done</Button>
        ) : (
          <NextStep product={product} />
        )
      }
      stage={
        <Stage
          fraction={adjusting ? sizing.stageAdjust : sizing.stageHome}
          header={
            adjusting ? undefined : (
              <View style={styles.header}>
                {back ? <BackButton surface="dark" /> : <View />}
                <CartButton surface="dark" />
              </View>
            )
          }
          footer={
            adjusting ? (
              <SizeStepper
                placement={placement}
                onChange={(next) => void placementStore.place(product.id, next)}
              />
            ) : product.drawable ? (
              <Segmented options={views} value={showing} onChange={setView} />
            ) : undefined
          }
        >
          {showing !== 'photo' ? (
            <LegPreview
              product={product}
              legs={mine.legs}
              alone={showing === 'guard'}
              adjusting={adjusting}
            />
          ) : (
            <View style={[styles.fill, product.drawable && styles.aboveSwitch]}>
              <ProductImage product={product} />
            </View>
          )}
        </Stage>
      }
    >
      {adjusting ? (
        <View style={styles.text}>
          <Body>
            {mine.legs?.L && mine.legs.R
              ? 'Drag the guard to move it. Pinch to size it. The other leg follows.'
              : 'Drag the guard to move it. Pinch to size it.'}
          </Body>
          {!isAsDesigned(placement) && (
            <TextButton onPress={() => void placementStore.place(product.id, AS_DESIGNED)}>
              Start over
            </TextButton>
          )}
        </View>
      ) : (
        <View style={styles.text}>
          {showing === 'leg' && (
            <Button variant="outline" style={styles.adjust} onPress={() => setAdjusting(true)}>
              Move or resize
            </Button>
          )}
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
                // A photo is one fixed set of colors; the 3D guard shows the pick.
                if (showing === 'photo') setView('guard');
              }}
            />
          </View>
          <Body color={colors.textSecondary}>{product.description}</Body>
        </View>
      )}
    </Screen>
  );
}

/** The customer's own legs, from the scan their cart is made for, or null. */
function useMyLegs() {
  const { sessions, loading } = useScanSessions();
  const { cart } = useCart();
  const mine = useScanSession(cartScan(sessions, cart.scanKey)?.key ?? '');
  const legs = useSessionLegs(mine);
  return { legs: legs.L || legs.R ? legs : null, loading: loading || mine.loading };
}

function LegPreview({
  product,
  legs,
  alone,
  adjusting,
}: {
  product: Product;
  legs: Legs | null;
  alone: boolean;
  adjusting: boolean;
}) {
  const placement = usePlacement(product.id);
  const insets = useSafeAreaInsets();
  const products = useMemo(() => [product], [product]);
  const { design, paint } = useWornGuard(products, product);
  const sample = useMemo(() => ({ R: plainLeg() }), []);
  const shown: Legs = alone ? sample : (legs ?? sample);
  const focus = shown.L && shown.R ? 'both' : shown.L ? 'L' : 'R';
  return (
    <View style={styles.fill}>
      <LegViewer
        legs={shown}
        focus={focus}
        // The camera starts over: a guard alone is framed much closer.
        key={alone ? 'alone' : 'worn'}
        design={design}
        alone={alone}
        covered={{ top: insets.top, bottom: sizing.hitTarget + spacing.lg }}
        paint={paint}
        placement={alone ? undefined : placement}
        adjusting={adjusting}
        onPlaced={(next) => void placementStore.place(product.id, next)}
        label={
          alone
            ? product.name
            : legs
              ? `${product.name} on your legs`
              : `${product.name} on a sample leg`
        }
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
  const { cart } = useCart();
  const { sessions, loading } = useScanSessions();
  const picks = resolvePicks(product.colorOptions, usePicks().picks[product.id]);
  const guard = JSON.stringify([product.id, picks]);
  // What was just added. Another color is another guard, so it asks again.
  const [added, setAdded] = useState<string | null>(null);
  useFocusEffect(useCallback(() => () => setAdded(null), []));

  if (!product.purchasable) {
    return <Button disabled>Coming soon</Button>;
  }
  const justAdded = added === guard;
  if (justAdded || cartCount(cart) >= MAX_CHECKOUT_ITEMS) {
    const scanned = loading || cartScan(sessions, null) !== null;
    return (
      <>
        <View accessibilityLiveRegion="polite">
          <Body variant="bodySmall">
            {!justAdded
              ? `Your cart is full. ${MAX_CHECKOUT_ITEMS} is the most per order.`
              : scanned
                ? 'Added to your cart.'
                : 'Added. Scan your legs when you are ready.'}
          </Body>
        </View>
        <Button variant="secondary" onPress={() => router.push('/cart')}>
          View cart
        </Button>
      </>
    );
  }
  return (
    <Button
      onPress={() => {
        setAdded(guard);
        void cartStore.update((c) => addToCart(c, product.id, picks));
      }}
    >
      Add to cart
    </Button>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', justifyContent: 'space-between' },
  text: { gap: spacing.sm },
  adjust: { marginBottom: spacing.sm },
  price: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  picker: { marginVertical: spacing.md },
  fill: { flex: 1 },
  aboveSwitch: { paddingBottom: sizing.hitTarget + spacing.md },
  missing: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  tight: { padding: spacing.md },
  image: { flex: 1, width: '100%', height: undefined },
});
