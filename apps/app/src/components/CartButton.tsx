import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useCart } from '../hooks/useCart';
import { cartCount } from '../lib/cart';
import { colors, radius, sizing, spacing, typography } from '../theme/tokens';

const BADGE = 20;

/** The way into the cart, with how much is in it. */
export function CartButton({ surface = 'light' }: { surface?: 'light' | 'dark' }) {
  const router = useRouter();
  const count = cartCount(useCart().cart);
  const onDark = surface === 'dark';
  return (
    <Pressable
      onPress={() => router.push('/cart')}
      accessibilityRole="button"
      accessibilityLabel={`Cart, ${count === 0 ? 'empty' : count === 1 ? '1 item' : `${count} items`}`}
      hitSlop={spacing.sm}
      style={({ pressed }) => [
        styles.box,
        { backgroundColor: onDark ? colors.surfaceDarkRaised : colors.surfaceMuted },
        pressed && styles.pressed,
      ]}
    >
      <Feather name="shopping-cart" size={22} color={onDark ? colors.onDark : colors.textPrimary} />
      {count > 0 && (
        <View style={styles.badge}>
          <Text allowFontScaling={false} style={styles.count}>
            {count}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: {
    width: sizing.hitTarget,
    height: sizing.hitTarget,
    borderRadius: radius,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.7 },
  badge: {
    position: 'absolute',
    top: -spacing.xs,
    right: -spacing.xs,
    minWidth: BADGE,
    height: BADGE,
    borderRadius: radius / 2,
    backgroundColor: colors.action,
    alignItems: 'center',
    justifyContent: 'center',
  },
  count: { ...typography.caption, color: colors.onAction },
});
