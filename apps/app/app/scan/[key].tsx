import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { ActivityIndicator, Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BackButton } from '../../src/components/BackButton';
import { Body } from '../../src/components/Body';
import { Button } from '../../src/components/Button';
import { Heading } from '../../src/components/Heading';
import { LegViewer } from '../../src/components/LegViewer';
import type { Legs } from '../../src/components/LegViewerScene';
import { ListGroup, ListRow } from '../../src/components/List';
import { Screen } from '../../src/components/Screen';
import { Segmented } from '../../src/components/Segmented';
import { Stage } from '../../src/components/Stage';
import { EmptyState, ErrorState } from '../../src/components/StateView';
import { useDeleteScanSession, useScanSession, useSessionLegs } from '../../src/hooks/useScans';
import { isCaptureSupported } from '../../src/lib/capture';
import { resumeParams } from '../../src/lib/captureSession';
import {
  failedStepGuidance,
  formatSessionDate,
  LEG_LABEL,
  legsDiffer,
  legsToRescan,
  orderableLegs,
  SCAN_STATUS_LABEL,
  sessionLegs,
  sessionStatus,
  type Scan,
  type ScanSession,
  type SessionStatus,
} from '../../src/lib/library';
import type { Leg } from '../../src/lib/upload';
import type { Focus } from '../../src/lib/viewerMotion';
import { colors, sizing, spacing } from '../../src/theme/tokens';

// In the order they stand: the legs face us, so the left one is on our right.
const LEG_OPTIONS = [
  { id: 'R', label: 'Right' },
  { id: 'both', label: 'Both' },
  { id: 'L', label: 'Left' },
] as const;

export default function ScanDetailScreen() {
  const router = useRouter();
  // fresh=1: the capture flow just saved this scan and sent the user here to
  // keep it, rescan, or delete it.
  const { key, fresh } = useLocalSearchParams<{ key: string; fresh?: string }>();
  const { session, measurements, models, loading, error, reload } = useScanSession(key ?? '');
  const { remove, deleting, error: deleteError } = useDeleteScanSession(session);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const legs = useSessionLegs({ session, measurements, models });
  async function deleteScan() {
    if (await remove()) router.navigate('/');
  }

  if (!session) {
    if (loading) {
      return (
        <Screen stage={<LoadingStage label="Loading this scan" />}>
          <View />
        </Screen>
      );
    }
    return (
      <Screen onRefresh={reload} refreshing={false}>
        <BackButton />
        <View style={styles.message}>
          {error ? (
            <ErrorState
              title="This scan did not load."
              line="Check your connection."
              onRetry={reload}
            />
          ) : (
            <EmptyState title="Scan not found" line="It may have been deleted." />
          )}
        </View>
      </Screen>
    );
  }

  const status = sessionStatus(session);
  const canCapture = isCaptureSupported(Platform.OS);
  const orderable = orderableLegs(session, measurements);
  const scanAgain = () => {
    const resume = legsToRescan(session);
    router.push({ pathname: '/capture', params: resume ? resumeParams(resume) : {} });
  };
  const footer: ReactNode[] = [];
  if (status === 'needs_rescan') {
    footer.push(
      <Button key="rescan" onPress={scanAgain}>
        Scan again
      </Button>,
    );
  }
  if (status === 'one_leg') {
    footer.push(
      <Button key="other" onPress={scanAgain}>
        Scan the other leg
      </Button>,
    );
  }
  // The scan ends at the customer's own legs. Guards are tried on and bought in the shop.
  if (orderable.length > 0 && status !== 'processing') {
    footer.push(
      <Button
        key="shop"
        variant={footer.length > 0 ? 'outline' : 'primary'}
        onPress={() => router.navigate('/shop')}
      >
        Pick your guards
      </Button>,
    );
  }
  if (status === 'processing' && fresh === '1') {
    footer.push(
      <Button key="done" variant="text" onPress={() => router.navigate('/')}>
        Done
      </Button>,
    );
  }

  const failedLeg = sessionLegs(session).find((scan) => scan.status === 'failed');
  const line = failedLeg
    ? failedStepGuidance(failedLeg.failedStep)
    : status === 'processing'
      ? 'Your legs show up here when they are ready.'
      : `Scanned ${formatSessionDate(session.createdAt)}`;

  return (
    <Screen
      onRefresh={reload}
      // It reloads by itself while measuring; the spinner is for a pull.
      refreshing={loading && status !== 'processing'}
      footer={footer.length > 0 && !confirmingDelete ? footer : undefined}
      stage={<ResultStage legs={legs} status={status} loading={loading} />}
    >
      <View style={styles.title}>
        <Heading level="h1">{resultTitle(session, status)}</Heading>
        <Body color={colors.textSecondary}>{line}</Body>
      </View>

      {error && <ErrorState title="Measurements did not load." onRetry={reload} />}

      {legsDiffer(
        measurements.get(session.left?.id ?? ''),
        measurements.get(session.right?.id ?? ''),
      ) && <Body>Your legs came out quite different. If that looks wrong, scan them again.</Body>}

      <ListGroup>
        <LegRow leg="L" scan={session.left} pairId={pairIdOf(session)} />
        <LegRow leg="R" scan={session.right} pairId={pairIdOf(session)} />
      </ListGroup>

      <ListGroup>
        {status === 'ready' && canCapture && (
          <ListRow label="Scan again" onPress={() => router.push('/capture')} />
        )}
        <ListRow
          label="Delete scan"
          tone="danger"
          icon={null}
          onPress={() => setConfirmingDelete(true)}
          disabled={confirmingDelete}
          accessibilityState={{ expanded: confirmingDelete }}
        >
          {confirmingDelete && (
            <View accessibilityLiveRegion="polite" style={styles.actions}>
              <Body variant="bodySmall">Both legs are erased. This cannot be undone.</Body>
              <Button variant="danger" busy={deleting} onPress={deleteScan}>
                {deleting ? 'Deleting' : 'Delete scan'}
              </Button>
              <Button variant="text" disabled={deleting} onPress={() => setConfirmingDelete(false)}>
                Keep it
              </Button>
            </View>
          )}
          {deleteError && <Body color={colors.danger}>{deleteError}</Body>}
        </ListRow>
      </ListGroup>
    </Screen>
  );
}

/** What the stage's footer covers. */
const CAPTION = spacing.lg + 20;
const CONTROL_AND_CAPTION = CAPTION + spacing.sm + sizing.hitTarget;

function LoadingStage({ label, words = false }: { label: string; words?: boolean }) {
  return (
    <Stage fraction={sizing.stageResult} header={<BackButton surface="dark" />}>
      <View
        style={styles.spinner}
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={label}
      >
        <ActivityIndicator color={colors.onDark} />
        {words && <Body color={colors.onDarkMuted}>{label}</Body>}
      </View>
    </Stage>
  );
}

function ResultStage({
  legs,
  status,
  loading,
}: {
  legs: Legs;
  status: SessionStatus;
  loading: boolean;
}) {
  const insets = useSafeAreaInsets();
  const [picked, setPicked] = useState<Focus>('both');
  const [turned, setTurned] = useState(false);
  const pair = Boolean(legs.L && legs.R);
  const only: Leg = legs.L ? 'L' : 'R';
  const focus: Focus = pair ? picked : only;

  // Both legs or neither: the pair is matched once the second one is measured, so the
  // first alone would change shape in front of the customer.
  if (status === 'processing') return <LoadingStage label="Building your legs" words />;
  if (!legs.L && !legs.R) {
    // Nothing to show but the way back: a failed scan needs its words, not a stage.
    return loading ? (
      <LoadingStage label="Loading this scan" />
    ) : (
      <Stage height={sizing.hitTarget + spacing.lg} header={<BackButton surface="dark" />} />
    );
  }

  return (
    <Stage
      fraction={sizing.stageResult}
      header={<BackButton surface="dark" />}
      footer={
        <View style={styles.controls}>
          {pair && <Segmented options={LEG_OPTIONS} value={picked} onChange={setPicked} />}
          {/* Kept in place once read, so the control above does not jump. */}
          <Body
            variant="caption"
            color={colors.onDarkMuted}
            style={turned ? styles.hidden : undefined}
            aria-hidden={turned}
          >
            {Platform.OS === 'web' ? 'Drag to turn.' : 'Drag to turn. Pinch to zoom.'}
          </Body>
        </View>
      }
    >
      <View style={styles.viewer}>
        <LegViewer
          legs={legs}
          focus={focus}
          covered={{ top: insets.top, bottom: pair ? CONTROL_AND_CAPTION : CAPTION }}
          onTurned={() => setTurned(true)}
          label={focus === 'both' ? 'Both of your legs' : LEG_LABEL[focus]}
          intro
          fallback={
            <View style={styles.spinner}>
              <Body color={colors.onDarkMuted}>This device cannot show your legs in 3D.</Body>
            </View>
          }
        />
      </View>
    </Stage>
  );
}

function resultTitle(session: ScanSession, status: SessionStatus): string {
  switch (status) {
    case 'processing':
      return 'Measuring your legs';
    case 'needs_rescan': {
      const failed = sessionLegs(session).filter((scan) => scan.status === 'failed');
      return failed.length === 1 && failed[0] && sessionLegs(session).length === 2
        ? `${LEG_LABEL[failed[0].leg]} needs another scan`
        : 'That scan did not work';
    }
    case 'ready':
      return 'Your legs';
    case 'one_leg':
      return session.left ? 'Your left leg' : 'Your right leg';
  }
}

/** The pair both legs share, or '' for a lone unpaired leg. */
function pairIdOf(session: ScanSession): string {
  return session.left?.pairId ?? session.right?.pairId ?? '';
}

/** Tapping a leg opens the hand-measurement screen: enter values for a
 * failed or missing leg, or check and adjust a measured one. */
function LegRow({ leg, scan, pairId }: { leg: Leg; scan: Scan | null; pairId: string }) {
  const router = useRouter();
  const byHand = !scan || scan.status === 'failed';
  const canOpen = byHand || scan.status === 'ready';
  return (
    <ListRow
      label={LEG_LABEL[leg]}
      value={byHand ? 'Measure by hand' : SCAN_STATUS_LABEL[scan.status]}
      accessibilityHint={byHand ? 'Enter this leg by hand' : 'Check or adjust the measurements'}
      onPress={
        canOpen
          ? () =>
              router.navigate({
                pathname: '/measure/[scanId]',
                params: {
                  scanId: scan?.id ?? 'new',
                  mode: byHand ? 'manual' : 'adjust',
                  pairId,
                  ...(scan ? {} : { leg }),
                },
              })
          : undefined
      }
    />
  );
}

const styles = StyleSheet.create({
  message: { marginTop: spacing.lg },
  title: { gap: spacing.xs, marginBottom: spacing.md },
  actions: { gap: spacing.sm },
  spinner: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md },
  controls: { alignItems: 'center', gap: spacing.sm },
  hidden: { opacity: 0 },
  viewer: { flex: 1 },
});
