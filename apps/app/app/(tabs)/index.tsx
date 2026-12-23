import { Feather } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Animated, Platform, Pressable, StyleSheet, View } from 'react-native';

import { Body } from '../../src/components/Body';
import { Button } from '../../src/components/Button';
import { GuardGlyph } from '../../src/components/GuardGlyph';
import { Heading } from '../../src/components/Heading';
import { Screen } from '../../src/components/Screen';
import { Stage } from '../../src/components/Stage';
import { ErrorState, LoadingState } from '../../src/components/StateView';
import { StatusLabel } from '../../src/components/StatusLabel';
import { Wordmark } from '../../src/components/Wordmark';
import { useSlideIn } from '../../src/hooks/useMotion';
import { useScanSessions } from '../../src/hooks/useScans';
import { isCaptureSupported } from '../../src/lib/capture';
import { resumeParams } from '../../src/lib/captureSession';
import { homeState } from '../../src/lib/home';
import {
  formatSessionDate,
  legsToRescan,
  SCAN_STATUS_LABEL,
  SESSION_STATUS_LABEL,
  sessionStatus,
  type Scan,
  type ScanSession,
} from '../../src/lib/library';
import { listView } from '../../src/lib/uiState';
import { colors, radius, sizing, spacing, typography } from '../../src/theme/tokens';

import guardPair from '../../assets/products/guard-pair.png';

const ROWS_SHOWN = 3;

export default function HomeScreen() {
  const router = useRouter();
  const { sessions, loading, error, reload } = useScanSessions();
  const [showAll, setShowAll] = useState(false);
  const slide = useSlideIn(spacing.lg);
  // One to three lines, more with large text: the guards take what is left above it.
  const [headlineHeight, setHeadlineHeight] = useState(0);
  // hasLiDAR is unknown until the native module can query it (src/lib/capture.ts),
  // so every iPhone sees the entry point; the capture screen runs the real check.
  const canCapture = isCaptureSupported(Platform.OS);

  // Refresh when the tab regains focus (e.g. back from a capture) but not on
  // the first focus, which the hook's own initial load already covers.
  const focusedOnce = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (focusedOnce.current) {
        reload();
      }
      focusedOnce.current = true;
    }, [reload]),
  );

  const view = listView({ loading, error, count: sessions.length });
  const newest = sessions[0];
  const { headline, line, action } = homeState(newest, canCapture);
  const startScan = () => router.push('/capture');
  const openScan = (key: string) => router.push({ pathname: '/scan/[key]', params: { key } });
  const act = () => {
    if (action?.to === 'shop') router.navigate('/shop');
    else if (action?.to === 'scan' && newest) openScan(newest.key);
    else {
      // Finish the pair that is missing a leg instead of starting another.
      const resume = newest && legsToRescan(newest);
      router.push({ pathname: '/capture', params: resume ? resumeParams(resume) : {} });
    }
  };
  const rows = showAll ? sessions : sessions.slice(0, ROWS_SHOWN);

  return (
    <Screen
      onRefresh={reload}
      refreshing={loading && sessions.length > 0}
      stage={
        <Stage
          fraction={sizing.stageHome}
          header={<Wordmark surface="dark" height={22} />}
          footer={
            <View
              style={styles.headline}
              onLayout={(e) => setHeadlineHeight(e.nativeEvent.layout.height)}
            >
              <Heading level="display" color={colors.onDark}>
                {headline}
              </Heading>
              {line && <Body color={colors.onDarkMuted}>{line}</Body>}
            </View>
          }
        >
          <View style={[styles.art, { paddingBottom: headlineHeight + spacing.lg }]}>
            <Animated.Image
              source={guardPair}
              resizeMode="contain"
              accessibilityIgnoresInvertColors
              style={[styles.pair, { transform: [{ translateX: slide }] }]}
            />
          </View>
        </Stage>
      }
    >
      {view === 'loading' && <LoadingState label="Loading your scans" />}

      {view === 'error' && (
        <>
          <ErrorState
            title="Your scans did not load."
            line="Check your connection."
            onRetry={reload}
          />
          {canCapture && (
            <Button variant="outline" onPress={startScan}>
              Start a scan
            </Button>
          )}
        </>
      )}

      {(view === 'empty' || view === 'content') && action && (
        <Button onPress={act}>{action.label}</Button>
      )}

      {sessions.length > 0 && (
        <View style={styles.list}>
          <View style={styles.listHeader}>
            <Heading level="h3">Your scans</Heading>
            {canCapture && action?.to !== 'capture' && (
              <Button variant="text" style={styles.newScan} onPress={startScan}>
                New scan
              </Button>
            )}
          </View>
          {rows.map((session, i) => (
            <SessionRow
              key={session.key}
              session={session}
              first={i === 0}
              onPress={() => openScan(session.key)}
            />
          ))}
          {!showAll && sessions.length > ROWS_SHOWN && (
            <Button variant="text" onPress={() => setShowAll(true)}>
              See all scans
            </Button>
          )}
        </View>
      )}
    </Screen>
  );
}

function SessionRow({
  session,
  first,
  onPress,
}: {
  session: ScanSession;
  first: boolean;
  onPress: () => void;
}) {
  const status = sessionStatus(session);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Scan from ${formatSessionDate(session.createdAt)}, ${SESSION_STATUS_LABEL[status]}. Left: ${legStatus(session.left)}. Right: ${legStatus(session.right)}.`}
      style={({ pressed }) => [styles.row, !first && styles.divider, pressed && styles.rowPressed]}
    >
      <LegsTile left={session.left !== null} right={session.right !== null} />
      <View style={styles.rowText}>
        <Body style={typography.button}>{formatSessionDate(session.createdAt)}</Body>
        <StatusLabel label={SESSION_STATUS_LABEL[status]} status={status} />
      </View>
      <Feather name="chevron-right" size={20} color={colors.textSecondary} />
    </Pressable>
  );
}

/** One small guard per scanned leg; a missing leg is an empty outline. */
function LegsTile({ left, right }: { left: boolean; right: boolean }) {
  return (
    <View style={styles.tile}>
      {[left, right].map((present, i) => (
        <GuardGlyph key={i} height={26} hollow={!present} />
      ))}
    </View>
  );
}

function legStatus(scan: Scan | null): string {
  return scan ? SCAN_STATUS_LABEL[scan.status] : 'Not scanned';
}

const styles = StyleSheet.create({
  // Off the right edge, clear of the headline below.
  art: { flex: 1, alignItems: 'flex-end', paddingTop: spacing.xl },
  pair: { height: '100%', aspectRatio: 1.01, width: undefined, marginRight: -spacing.xl },
  headline: { maxWidth: 270, gap: spacing.xs },
  list: { marginTop: spacing.xl },
  listHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: sizing.hitTarget,
  },
  newScan: { alignSelf: 'center', paddingHorizontal: 0 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 80,
    paddingVertical: spacing.sm,
  },
  divider: { borderTopWidth: 1, borderTopColor: colors.border },
  rowPressed: { opacity: 0.6 },
  rowText: { flex: 1, gap: 2 },
  tile: {
    width: 56,
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: radius,
    backgroundColor: colors.surfaceDark,
  },
});
