import type { PropsWithChildren, ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, sizing, spacing } from '../theme/tokens';

interface StageProps extends PropsWithChildren {
  /** Fraction of the window height (sizing.stage*), or a fixed height in pt plus the top inset. */
  fraction?: number;
  height?: number;
  /** Top row, clear of the status bar: a wordmark or a back control. */
  header?: ReactNode;
  /** Pinned to the bottom edge, over the children. */
  footer?: ReactNode;
}

const OVERSCROLL = 600;

/** Full-bleed dark block that runs up under the status bar. Children fill it. */
export function Stage({ fraction, height, header, footer, children }: StageProps) {
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const tall =
    height !== undefined
      ? height + insets.top
      : Math.max(sizing.stageMin, Math.round(window.height * (fraction ?? sizing.stageHome)));
  return (
    <View style={[styles.stage, { height: tall }]}>
      {/* Pulling to refresh must not uncover the light field above. */}
      <View style={styles.overscroll} />
      <View style={StyleSheet.absoluteFill}>{children}</View>
      {header && (
        <View style={[styles.header, { top: insets.top + spacing.sm }]} pointerEvents="box-none">
          {header}
        </View>
      )}
      {footer && (
        <View style={styles.footer} pointerEvents="box-none">
          {footer}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stage: { width: '100%', backgroundColor: colors.surfaceDark },
  overscroll: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: -OVERSCROLL,
    height: OVERSCROLL,
    backgroundColor: colors.surfaceDark,
  },
  header: { position: 'absolute', left: sizing.gutter, right: sizing.gutter },
  footer: {
    position: 'absolute',
    left: sizing.gutter,
    right: sizing.gutter,
    bottom: spacing.lg,
  },
});
