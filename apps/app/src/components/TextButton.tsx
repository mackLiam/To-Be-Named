import { Pressable, StyleSheet, Text } from 'react-native';

import { colors, maxFontScale, sizing, typography } from '../theme/tokens';

/** A small action beside content, lined up with the text around it. Full-width
 * text actions are <Button variant="text">; links out of the app are TextLink. */
export function TextButton({
  children,
  onPress,
  accessibilityLabel,
}: {
  children: string;
  onPress: () => void;
  accessibilityLabel?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [styles.box, pressed && styles.pressed]}
    >
      <Text maxFontSizeMultiplier={maxFontScale.button} style={styles.label}>
        {children}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: { minHeight: sizing.hitTarget, justifyContent: 'center' },
  pressed: { opacity: 0.6 },
  label: { ...typography.bodyStrong, color: colors.action },
});
