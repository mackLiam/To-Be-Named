import { Feather } from '@expo/vector-icons';
import { resolvePicks, type ColorPart, type ColorPicks } from '@forms/shared/colors';
import { Pressable, StyleSheet, View } from 'react-native';

import { checkColor, needsOutline, pickableParts } from '../lib/guardColors';
import { colors, radius, sizing, spacing } from '../theme/tokens';
import { Body } from './Body';

/** Swatches for every part that has a choice. Renders nothing when none does. */
export function ColorPicker({
  parts,
  picks,
  onPick,
}: {
  parts: readonly ColorPart[];
  picks: ColorPicks | undefined;
  onPick: (partId: string, colorId: string) => void;
}) {
  const shown = pickableParts(parts);
  if (shown.length === 0) return null;
  const chosen = resolvePicks(parts, picks);
  return (
    <View style={styles.parts}>
      {shown.map((part) => (
        <View key={part.id} style={styles.part}>
          <View style={styles.header}>
            <Body variant="bodyStrong">{part.name}</Body>
            <Body color={colors.textSecondary}>
              {part.colors.find((color) => color.id === chosen[part.id])?.name}
            </Body>
          </View>
          <View
            style={styles.swatches}
            accessibilityRole="radiogroup"
            accessibilityLabel={`${part.name} color`}
          >
            {part.colors.map((color) => {
              const selected = color.id === chosen[part.id];
              return (
                <Pressable
                  key={color.id}
                  onPress={() => onPick(part.id, color.id)}
                  accessibilityRole="radio"
                  accessibilityLabel={color.name}
                  accessibilityState={{ checked: selected }}
                  style={({ pressed }) => [
                    styles.target,
                    selected && styles.selected,
                    pressed && styles.pressed,
                  ]}
                >
                  <View
                    style={[
                      styles.fill,
                      { backgroundColor: color.hex },
                      needsOutline(color.hex) && styles.outline,
                    ]}
                  >
                    {selected && <Feather name="check" size={18} color={checkColor(color.hex)} />}
                  </View>
                </Pressable>
              );
            })}
          </View>
        </View>
      ))}
    </View>
  );
}

const RING = 2;
const FILL = 32;

const styles = StyleSheet.create({
  parts: { gap: spacing.lg },
  part: { gap: spacing.xs },
  header: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  swatches: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    // The fills, not their touch targets, line up with the text above.
    marginLeft: (FILL - sizing.hitTarget) / 2,
  },
  target: {
    width: sizing.hitTarget,
    height: sizing.hitTarget,
    borderRadius: radius,
    borderWidth: RING,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  selected: { borderColor: colors.textPrimary },
  pressed: { backgroundColor: colors.surfaceMuted },
  fill: {
    width: FILL,
    height: FILL,
    borderRadius: radius / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  outline: { borderWidth: 1, borderColor: colors.neutral[500] },
});
