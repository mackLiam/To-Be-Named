import { Pressable, StyleSheet, View } from 'react-native';

import { colors, radius, sizing, spacing } from '../theme/tokens';
import { Body } from './Body';

/** Two or three exclusive choices, for use on dark. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
}) {
  return (
    <View style={styles.row} accessibilityRole="tablist">
      {options.map((option) => {
        const selected = option.id === value;
        return (
          <Pressable
            key={option.id}
            onPress={() => onChange(option.id)}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            style={[styles.segment, selected && styles.selected]}
          >
            <Body variant="label" color={selected ? colors.textPrimary : colors.onDark}>
              {option.label}
            </Body>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignSelf: 'center',
    backgroundColor: colors.surfaceDarkRaised,
    borderRadius: radius,
    overflow: 'hidden',
  },
  segment: {
    minHeight: sizing.hitTarget,
    minWidth: 88,
    paddingHorizontal: spacing.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selected: { backgroundColor: colors.background, borderRadius: radius },
});
