import { Feather } from '@expo/vector-icons';
import { useFocusEffect, useSegments } from 'expo-router';
import { setStatusBarStyle } from 'expo-status-bar';
import { useCallback, useState, type PropsWithChildren, type ReactNode } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ScrollLockContext } from '../hooks/useScrollLock';
import { colors, maxFontScale, sizing, spacing, typography } from '../theme/tokens';
import { Heading } from './Heading';

interface ScreenProps extends PropsWithChildren {
  /** A <Stage>, drawn full-bleed above the content and under the status bar. */
  stage?: ReactNode;
  /** Large left-aligned screen title, no trailing period. */
  title?: string;
  /** Level with the title, on the right. */
  titleAction?: ReactNode;
  /** Above the title, for a back control. */
  head?: ReactNode;
  /** A browsing screen: uses the width of a big window instead of one column. */
  wide?: boolean;
  /** Pinned below the scroll area: the one primary action on flow screens. */
  footer?: ReactNode;
  /** Enables pull-to-refresh. */
  onRefresh?: () => void;
  refreshing?: boolean;
  /**
   * A back control above the content, for stack screens shown without a
   * native header. On web there is no swipe-back, so without this a guided
   * screen can feel like a dead end.
   */
  back?: { label: string; onPress: () => void };
}

/**
 * Base page frame on the light field. Content is left-aligned and capped
 * so buttons stay thumb-width on a wide web window; tab screens get their
 * bottom inset from the tab bar, footer screens take it here.
 */
export function Screen({
  children,
  stage,
  title,
  titleAction,
  head,
  wide = false,
  footer,
  onRefresh,
  refreshing = false,
  back,
}: ScreenProps) {
  const onStage = Boolean(stage);
  const [locked, setLocked] = useState(false);
  // The scan sheet leaves the status bar over the darkened screen behind it.
  const inSheet = useSegments()[0] === 'capture-info';
  const lightBar = onStage || inSheet;
  // On focus, not on mount: tab screens stay mounted behind each other.
  useFocusEffect(
    useCallback(() => {
      setStatusBarStyle(lightBar ? 'light' : 'dark');
    }, [lightBar]),
  );
  return (
    <SafeAreaView
      style={styles.safeArea}
      edges={[
        ...(onStage ? [] : (['top'] as const)),
        'left',
        'right',
        ...(footer ? (['bottom'] as const) : []),
      ]}
    >
      <ScrollView
        style={styles.container}
        scrollEnabled={!locked}
        automaticallyAdjustKeyboardInsets
        // A tap on a button while the keyboard is up should press it, not
        // only dismiss the keyboard (sign-in and profile forms).
        keyboardShouldPersistTaps="handled"
        refreshControl={
          onRefresh && (
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={onStage ? colors.onDark : colors.textPrimary}
              colors={[colors.action]}
            />
          )
        }
      >
        <ScrollLockContext value={setLocked}>{stage}</ScrollLockContext>
        <View style={[styles.content, wide && styles.wide]}>
          {back && <BackBar {...back} />}
          {head}
          {title && (
            <View style={styles.title}>
              <Heading level="h1">{title}</Heading>
              {titleAction}
            </View>
          )}
          {children}
        </View>
      </ScrollView>
      {footer && <View style={styles.footer}>{footer}</View>}
    </SafeAreaView>
  );
}

function BackBar({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={spacing.sm}
      style={({ pressed }) => [styles.back, pressed && styles.backPressed]}
    >
      <Feather name="chevron-left" size={22} color={colors.textPrimary} />
      <Text maxFontSizeMultiplier={maxFontScale.button} style={styles.backLabel}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  container: {
    flex: 1,
  },
  content: {
    width: '100%',
    maxWidth: sizing.column,
    paddingHorizontal: sizing.gutter,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xxl,
  },
  wide: { maxWidth: sizing.wideColumn },
  title: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.lg,
  },
  // The rule marks the pinned action as separate from the scrolling content.
  footer: {
    width: '100%',
    maxWidth: sizing.column,
    paddingHorizontal: sizing.gutter,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    gap: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  back: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    minHeight: sizing.hitTarget,
    marginLeft: -spacing.sm,
    marginTop: -spacing.md,
    marginBottom: spacing.md,
    paddingRight: spacing.sm,
    gap: spacing.xs,
  },
  backPressed: { opacity: 0.6 },
  backLabel: { ...typography.button, color: colors.textPrimary },
});
