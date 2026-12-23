import { Feather } from '@expo/vector-icons';
import { Pressable, StyleSheet, View } from 'react-native';

import { canStep, stepSize, type Placement } from '../lib/placement';
import { colors, radius, sizing, spacing } from '../theme/tokens';
import { Body } from './Body';

/** Smaller and larger, for anyone who cannot or does not want to pinch. On dark. */
export function SizeStepper({
  placement,
  onChange,
}: {
  placement: Placement;
  onChange: (placement: Placement) => void;
}) {
  const step = (direction: 1 | -1) => {
    const able = canStep(placement, direction);
    return (
      <Pressable
        onPress={() => onChange(stepSize(placement, direction))}
        disabled={!able}
        accessibilityRole="button"
        accessibilityLabel={direction === 1 ? 'Larger' : 'Smaller'}
        accessibilityState={{ disabled: !able }}
        style={({ pressed }) => [styles.step, (pressed || !able) && styles.dim]}
      >
        <Feather name={direction === 1 ? 'plus' : 'minus'} size={22} color={colors.onDark} />
      </Pressable>
    );
  };
  return (
    <View style={styles.row}>
      {step(-1)}
      <View style={styles.size} accessibilityLiveRegion="polite">
        <Body variant="label" color={colors.onDark}>
          {`Size ${Math.round(placement.size * 100)}%`}
        </Body>
      </View>
      {step(1)}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignSelf: 'center',
    alignItems: 'center',
    backgroundColor: colors.surfaceDarkRaised,
    borderRadius: radius,
  },
  step: {
    width: sizing.hitTarget + spacing.md,
    height: sizing.hitTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dim: { opacity: 0.4 },
  size: { minWidth: 96, alignItems: 'center' },
});
