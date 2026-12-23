import type { Measurements } from '@forms/shared';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BackButton } from '../../src/components/BackButton';
import { Body } from '../../src/components/Body';
import { Button } from '../../src/components/Button';
import { ColorPicker } from '../../src/components/ColorPicker';
import { GuardPicker } from '../../src/components/GuardPicker';
import { FitDrawing } from '../../src/components/FitPreview';
import { Heading } from '../../src/components/Heading';
import { LegViewer } from '../../src/components/LegViewer';
import type { Legs } from '../../src/components/LegViewerScene';
import { ListGroup, ListRow } from '../../src/components/List';
import { Screen } from '../../src/components/Screen';
import { Segmented } from '../../src/components/Segmented';
import { Stage } from '../../src/components/Stage';
import { EmptyState, ErrorState } from '../../src/components/StateView';
import { usePicks } from '../../src/hooks/usePicks';
import { useProducts } from '../../src/hooks/useProducts';
import { useDeleteScanSession, useScanSession, useSessionLegs } from '../../src/hooks/useScans';
import { useWornGuard } from '../../src/hooks/useWornGuard';
import { resumeParams } from '../../src/lib/captureSession';
import { orderableFirst } from '../../src/lib/catalog';
import { computeFitPreview } from '../../src/lib/fitPreview';
import { pickableParts } from '../../src/lib/guardColors';
import { plainLeg } from '../../src/lib/guardGeometry';
import {
  failedStepGuidance,
  formatSessionDate,
  LEG_LABEL,
  legsToRescan,
  orderableLegs,
  SCAN_STATUS_LABEL,
  sessionLegs,
  sessionStatus,
  type Scan,
  type ScanSession,
  type SessionStatus,
} from '../../src/lib/library';
import { pickColor, rememberProduct } from '../../src/lib/pickStore';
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
  const { picks: allPicks, lastProductId } = usePicks();
  const legs = useSessionLegs({ session, measurements, models });
  // Every guard with a real shape can be tried on, whether or not it is on sale.
  const guards = orderableFirst(useProducts().data.filter((p) => p.drawable));
  const guard = guards.find((p) => p.id === lastProductId) ?? guards[0];
  const worn = useWornGuard(guards, guard);
  const parts = guard?.colorOptions ?? [];
  const picks = guard && allPicks[guard.id];

  async function deleteThen(rescan: boolean) {
    if (await remove()) {
      router.navigate('/');
      if (rescan) {
        router.push('/capture-info');
      }
    }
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
  const orderable = orderableLegs(session, measurements);
  const scanAgain = () => {
    const resume = legsToRescan(session);
    router.push({ pathname: '/capture-info', params: resume ? resumeParams(resume) : {} });
  };
  const order = () =>
    router.navigate({
      pathname: '/order/[key]',
      params: { key: session.key, ...(guard && { product: guard.id }) },
    });
  const orderLabel = orderable.length === 2 ? 'Order your pair' : 'Order one guard';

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
  // While the other leg is still being measured, waiting gets a pair.
  if (orderable.length > 0 && status !== 'processing') {
    const comingSoon = guard !== undefined && !guard.purchasable;
    if (comingSoon && footer.length === 0) {
      footer.push(
        <Button key="soon" disabled>
          Coming soon
        </Button>,
      );
    }
    if (!comingSoon)
      footer.push(
        <Button key="order" variant={footer.length > 0 ? 'outline' : 'primary'} onPress={order}>
          {orderLabel}
        </Button>,
      );
  }
  if (status === 'processing') {
    footer.push(
      <Button key="check" variant="outline" onPress={reload} busy={loading}>
        Check again
      </Button>,
    );
    if (fresh === '1') {
      footer.push(
        <Button key="done" variant="text" onPress={() => router.navigate('/')}>
          Done
        </Button>,
      );
    }
  }

  const failedLeg = sessionLegs(session).find((scan) => scan.status === 'failed');
  const line = failedLeg
    ? failedStepGuidance(failedLeg.failedStep)
    : status === 'processing'
      ? 'This takes a few minutes.'
      : `Scanned ${formatSessionDate(session.createdAt)}`;

  return (
    <Screen
      onRefresh={reload}
      refreshing={loading}
      footer={footer.length > 0 ? footer : undefined}
      stage={
        <ResultStage
          legs={legs}
          left={session.left ? measurements.get(session.left.id) : undefined}
          right={session.right ? measurements.get(session.right.id) : undefined}
          status={status}
          loading={loading}
          worn={worn}
        />
      }
    >
      <View style={styles.title}>
        <Heading level="h1">{resultTitle(session, status)}</Heading>
        <Body color={colors.textSecondary}>{line}</Body>
      </View>

      {orderable.length > 0 && guards.length > 1 && (
        <View style={styles.guards}>
          <GuardPicker
            products={guards}
            selectedId={guard?.id}
            loading={worn.loading}
            failed={worn.failed}
            onSelect={(product) => {
              if (product.id === guard?.id && worn.failed) worn.retry();
              rememberProduct(product.id);
            }}
          />
        </View>
      )}

      {guard && orderable.length > 0 && pickableParts(parts).length > 0 && (
        <View style={styles.picker}>
          <ColorPicker
            parts={parts}
            picks={picks}
            onPick={(part, color) => pickColor(guard.id, part, color)}
          />
        </View>
      )}

      {error && <ErrorState title="Measurements did not load." onRetry={reload} />}

      <ListGroup>
        <LegRow leg="L" scan={session.left} pairId={pairIdOf(session)} />
        <LegRow leg="R" scan={session.right} pairId={pairIdOf(session)} />
      </ListGroup>

      <ListGroup>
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
              <Button variant="danger" disabled={deleting} onPress={() => deleteThen(true)}>
                Delete and rescan
              </Button>
              <Button variant="outline" disabled={deleting} onPress={() => deleteThen(false)}>
                Delete only
              </Button>
              <Button variant="text" disabled={deleting} onPress={() => setConfirmingDelete(false)}>
                Cancel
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

function LoadingStage({ label }: { label: string }) {
  return (
    <Stage fraction={sizing.stageResult} header={<BackButton surface="dark" />}>
      <View
        style={styles.spinner}
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={label}
      >
        <ActivityIndicator color={colors.onDark} />
      </View>
    </Stage>
  );
}

function ResultStage({
  legs,
  left,
  right,
  status,
  loading,
  worn,
}: {
  legs: Legs;
  left: Measurements | undefined;
  right: Measurements | undefined;
  status: SessionStatus;
  loading: boolean;
  worn: Pick<ReturnType<typeof useWornGuard>, 'design' | 'paint'>;
}) {
  const insets = useSafeAreaInsets();
  const [picked, setPicked] = useState<Focus>('both');
  const [turned, setTurned] = useState(false);
  const waiting = useMemo(() => ({ R: plainLeg() }), []);
  const pair = Boolean(legs.L && legs.R);
  const only: Leg = legs.L ? 'L' : 'R';
  const focus: Focus = pair ? picked : only;
  const fit = legs.L ?? legs.R;
  const drawn = focus === 'both' ? right : focus === 'L' ? left : right;
  const flat = useMemo(() => (drawn ? computeFitPreview(drawn) : null), [drawn]);

  if (!fit && status !== 'processing') {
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
        fit && (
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
        )
      }
    >
      <View style={styles.viewer}>
        <LegViewer
          legs={fit ? legs : waiting}
          focus={fit ? focus : 'R'}
          covered={{ top: insets.top, bottom: pair ? CONTROL_AND_CAPTION : CAPTION }}
          onTurned={() => setTurned(true)}
          design={fit ? worn.design : null}
          paint={worn.paint}
          label={
            !fit
              ? 'A leg being measured'
              : focus === 'both'
                ? 'Both legs wearing your guards'
                : `${LEG_LABEL[focus]} wearing your guard`
          }
          intro={fit !== null}
          fallback={
            flat?.ok ? (
              <View style={[styles.viewer, styles.flat, { paddingTop: insets.top }]}>
                <FitDrawing geometry={flat} paint={worn.paint} />
              </View>
            ) : null
          }
          // Remount when the real leg replaces the plain one, so it gets its entrance.
          key={fit ? 'fit' : 'waiting'}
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
      return 'Your pair';
    case 'one_leg':
      return session.left ? 'Your left guard' : 'Your right guard';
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
  guards: { marginBottom: spacing.md },
  picker: { marginBottom: spacing.lg },
  actions: { gap: spacing.sm },
  spinner: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  controls: { alignItems: 'center', gap: spacing.sm },
  hidden: { opacity: 0 },
  viewer: { flex: 1 },
  flat: { paddingBottom: CONTROL_AND_CAPTION },
});
