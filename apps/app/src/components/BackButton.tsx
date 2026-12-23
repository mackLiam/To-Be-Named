import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet } from 'react-native';

import { colors, radius, sizing, spacing } from '../theme/tokens';

/** The one back control on screens without a native header. */
export function BackButton({ surface = 'light' }: { surface?: 'light' | 'dark' }) {
  const router = useRouter();
  const onDark = surface === 'dark';
  return (
    <Pressable
      // A deep link can open a screen with nothing behind it.
      onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
      accessibilityRole="button"
      accessibilityLabel="Back"
      hitSlop={spacing.sm}
      style={({ pressed }) => [
        styles.box,
        { backgroundColor: onDark ? colors.surfaceDarkRaised : colors.surfaceMuted },
        pressed && styles.pressed,
      ]}
    >
      <Feather name="chevron-left" size={24} color={onDark ? colors.onDark : colors.textPrimary} />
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
});
