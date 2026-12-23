import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, View } from 'react-native';

import type { Product } from '../lib/api';
import {
  lineColors,
  lineProblem,
  mergeLines,
  recolor,
  setColors,
  setQuantity,
  type CartLine,
} from '../lib/cart';
import { cartStore } from '../lib/cartStore';
import { formatMoney } from '../lib/checkout';
import { needsOutline, pickableParts } from '../lib/guardColors';
import { colors, radius, sizing, spacing } from '../theme/tokens';
import { Body } from './Body';
import { ColorPicker } from './ColorPicker';
import { Heading } from './Heading';
import { ProductImage } from './ProductDetail';
import { TextButton } from './TextButton';

/** One guard in the cart. `guards` is how many are printed per set: one per leg. */
export function CartLineRow({
  line,
  product,
  guards,
  full,
  locked,
  onRemove,
  onChange,
}: {
  line: CartLine;
  /** Undefined when it left the shop. */
  product: Product | undefined;
  guards: number;
  full: boolean;
  /** Payment is opening: nothing may change under it. */
  locked: boolean;
  onRemove: () => void;
  /** Any other change, so an open Undo can go away. */
  onChange: () => void;
}) {
  const router = useRouter();
  const [picking, setPicking] = useState(false);
  const problem = lineProblem(line, product);
  const name = product?.name ?? 'Guard';
  const parts = product?.colorOptions ?? [];
  const changeable = problem !== 'gone' && pickableParts(parts).length > 0;

  function quantity(next: number) {
    onChange();
    void cartStore.update((cart) => setQuantity(cart, line.id, next));
    AccessibilityInfo.announceForAccessibility(`${next} ${name}`);
  }

  return (
    <View style={styles.line}>
      <View style={styles.top}>
        <Pressable
          disabled={problem === 'gone'}
          onPress={() => router.push({ pathname: '/product/[id]', params: { id: line.productId } })}
          accessibilityRole="button"
          accessibilityLabel={`See ${name}`}
          style={[styles.picture, problem && styles.dim]}
        >
          {product && <ProductImage product={product} place="tile" />}
        </Pressable>
        <View style={styles.words}>
          <Heading level="h3">{name}</Heading>
          {product && !problem && (
            <Body variant="bodySmall" color={colors.textSecondary}>
              {`${formatMoney(product.priceCents, product.currency)} per guard`}
            </Body>
          )}
          {problem && (
            <Body variant="bodyStrong" color={colors.danger}>
              {problem === 'gone'
                ? 'No longer on sale'
                : 'A color you picked is no longer available'}
            </Body>
          )}
          {product && problem !== 'gone' && (
            <View style={styles.colors}>
              {lineColors(line, product).map((color) => (
                <View key={color.part} style={styles.color}>
                  <View
                    style={[
                      styles.dot,
                      { backgroundColor: color.hex },
                      needsOutline(color.hex) && styles.outline,
                    ]}
                  />
                  <Body variant="bodySmall">
                    {parts.length > 1
                      ? `${color.part_name}: ${color.color_name}`
                      : color.color_name}
                  </Body>
                </View>
              ))}
            </View>
          )}
        </View>
      </View>

      {product && !problem && (
        <View style={styles.amounts}>
          <View style={styles.stepper}>
            <Step
              icon="minus"
              label={`Remove one ${name}`}
              disabled={locked || line.quantity === 1}
              onPress={() => quantity(line.quantity - 1)}
            />
            <Body variant="bodyStrong" style={styles.quantity}>
              {guards === 2
                ? `${line.quantity} ${line.quantity === 1 ? 'pair' : 'pairs'}`
                : String(line.quantity)}
            </Body>
            <Step
              icon="plus"
              label={`Add one ${name}`}
              disabled={locked || full}
              onPress={() => quantity(line.quantity + 1)}
            />
          </View>
          <Body variant="bodyStrong">
            {formatMoney(product.priceCents * guards * line.quantity, product.currency)}
          </Body>
        </View>
      )}

      {picking && changeable && (
        <ColorPicker
          parts={parts}
          picks={line.colors}
          onPick={(part, color) => {
            onChange();
            void cartStore.update((cart) =>
              setColors(cart, line.id, recolor(line, parts, part, color)),
            );
          }}
        />
      )}
      {!locked && (
        <View style={styles.actions}>
          {changeable && (
            <TextButton
              onPress={() => {
                if (picking) void cartStore.update(mergeLines);
                setPicking(!picking);
              }}
            >
              {picking ? 'Done' : 'Change colors'}
            </TextButton>
          )}
          <TextButton onPress={onRemove} accessibilityLabel={`Remove ${name} from cart`}>
            Remove
          </TextButton>
        </View>
      )}
    </View>
  );
}

function Step({
  icon,
  label,
  disabled,
  onPress,
}: {
  icon: 'minus' | 'plus';
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [styles.step, pressed && styles.pressed]}
    >
      <Feather name={icon} size={18} color={disabled ? colors.disabled : colors.textPrimary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  line: { paddingVertical: spacing.md, gap: spacing.md },
  top: { flexDirection: 'row', gap: spacing.md },
  picture: {
    width: 80,
    height: 96,
    borderRadius: radius,
    overflow: 'hidden',
    backgroundColor: colors.surfaceMuted,
  },
  dim: { opacity: 0.4 },
  words: { flex: 1, gap: spacing.xs },
  colors: { flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.md, rowGap: spacing.xs },
  color: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  dot: { width: 12, height: 12, borderRadius: radius / 2 },
  outline: { borderWidth: 1, borderColor: colors.neutral[500] },
  amounts: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius,
  },
  step: {
    width: sizing.hitTarget,
    height: sizing.hitTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { backgroundColor: colors.surfaceMuted },
  quantity: { minWidth: sizing.hitTarget + spacing.md, textAlign: 'center' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.lg },
});
