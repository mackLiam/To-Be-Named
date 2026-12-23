import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet } from 'react-native';

import { useReducedMotion } from '../hooks/useMotion';
import type { Product } from '../lib/api';
import { priceLine } from '../lib/checkout';
import { colors, radius, sizing, spacing } from '../theme/tokens';
import { Body } from './Body';

/** Quick loads finish before this, so the word would only flicker. */
const LOADING_AFTER_MS = 300;

/** One row of guards to flip through; the leg above shows the picked one. Runs off
 * the screen edge, which is what says there are more. */
export function GuardPicker({
  products,
  selectedId,
  loading,
  failed,
  onSelect,
}: {
  products: readonly Product[];
  selectedId: string | undefined;
  /** The picked guard is not on the leg yet, or could not be. */
  loading: boolean;
  failed: boolean;
  onSelect: (product: Product) => void;
}) {
  const row = useRef<ScrollView>(null);
  const spots = useRef(new Map<string, number>());
  const reduced = useReducedMotion();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => setSlow(true), LOADING_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [loading, selectedId]);

  const reveal = (id: string, animated: boolean) => {
    const x = spots.current.get(id);
    if (x !== undefined) row.current?.scrollTo({ x: Math.max(0, x - spacing.xxl), animated });
  };

  if (products.length < 2) return null;
  return (
    <ScrollView
      ref={row}
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.bleed}
      contentContainerStyle={styles.row}
      accessibilityRole="radiogroup"
      accessibilityLabel="Guard"
    >
      {products.map((product) => {
        const selected = product.id === selectedId;
        const line = priceLine(product);
        const status =
          selected && failed ? 'Tap to try again' : selected && slow ? 'Loading' : line;
        return (
          <Pressable
            key={product.id}
            onLayout={(event) => {
              spots.current.set(product.id, event.nativeEvent.layout.x);
              if (selected) reveal(product.id, false);
            }}
            onPress={() => {
              onSelect(product);
              reveal(product.id, reduced === false);
            }}
            accessibilityRole="radio"
            accessibilityLabel={`${product.name}, ${status}`}
            accessibilityState={{ checked: selected }}
            style={({ pressed }) => [
              styles.chip,
              selected && styles.selected,
              pressed && !selected && styles.pressed,
            ]}
          >
            <Body variant="bodyStrong" color={selected ? colors.onDark : colors.textPrimary}>
              {product.name}
            </Body>
            <Body variant="caption" color={selected ? colors.onDarkMuted : colors.textSecondary}>
              {status}
            </Body>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  bleed: { marginHorizontal: -sizing.gutter, flexGrow: 0 },
  row: { gap: spacing.sm, paddingHorizontal: sizing.gutter },
  chip: {
    minHeight: sizing.control,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius,
    backgroundColor: colors.surfaceMuted,
  },
  selected: { backgroundColor: colors.surfaceDark },
  pressed: { opacity: 0.6 },
});
