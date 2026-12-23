import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Share, StyleSheet, View } from 'react-native';

import { BackButton } from '../src/components/BackButton';
import { Body } from '../src/components/Body';
import { Button } from '../src/components/Button';
import { Heading } from '../src/components/Heading';
import { ListGroup, ListRow } from '../src/components/List';
import { Screen } from '../src/components/Screen';
import { LoadingState } from '../src/components/StateView';
import { StepBar } from '../src/components/StepBar';
import { UnavailableNotice } from '../src/components/UnavailableNotice';
import { captureErrorMessage, useCaptureFlow } from '../src/hooks/useCaptureFlow';
import type { CaptureFlowState, CaptureMetaEnv } from '../src/hooks/useCaptureFlow';
import { isSessionComplete, LEG_ORDER, parseResume } from '../src/lib/captureSession';
import { NEW_SCAN_ID } from '../src/lib/manualSubmit';
import { giveConsent, SCAN_SUBJECTS, type ScanConsent } from '../src/lib/scanConsent';
import { hasSupabaseConfig } from '../src/lib/supabase';
import { uploadErrorMessage } from '../src/lib/upload';
import type { Leg } from '../src/lib/upload';
import type { CaptureState, PhotoCaptureMode } from '../modules/forms-capture';
import { colors, radius, spacing } from '../src/theme/tokens';

/** Device/OS context stamped onto the scan. Built here (not in useCaptureFlow)
 * so react-native stays out of that module's node-test import graph. Platform
 * exposes OS and version; a precise device model needs a native module we have
 * not added yet, so it is left null for now. */
function readCaptureEnv(consent: ScanConsent | null): CaptureMetaEnv {
  return {
    platform: Platform.OS,
    osVersion: String(Platform.Version ?? ''),
    deviceModel: null,
    consent,
  };
}

/**
 * The guided capture flow, one phase per screen. All state logic lives in
 * useCaptureFlow; backing out unmounts the hook, which cancels any in-flight
 * native work and removes event listeners.
 */
export default function CaptureScreen() {
  const router = useRouter();
  const resume = parseResume(useLocalSearchParams());
  const [consent, setConsent] = useState<ScanConsent | null>(null);
  // Read when a leg is saved: the flow keeps the options it was mounted with.
  const answered = useRef(consent);
  answered.current = consent;
  const { state, start, retryUpload, nextLeg, choosePhotoMode } = useCaptureFlow({
    pair: true,
    resume,
    captureEnv: () => readCaptureEnv(answered.current),
  });
  // One tap from the first leg to the second, not a screen in between.
  const startNextLeg = () => {
    nextLeg();
    start();
  };
  const session = state.session;
  const pairComplete = session != null && isSessionComplete(session);

  // Once every leg is saved, open the pair. replace() so the back button does
  // not land on a finished capture. Without a backend the uploads are simulated
  // and the files exist only on this phone, so stay here (UploadedSection).
  useEffect(() => {
    if (state.phase === 'uploaded' && pairComplete && session && hasSupabaseConfig()) {
      router.replace({ pathname: '/scan/[key]', params: { key: session.pairId, fresh: '1' } });
    }
  }, [state.phase, pairComplete, session, router]);

  // "Enter measurements by hand" from inside the solo capture. replace() so
  // back does not reopen the camera.
  useEffect(() => {
    if (state.phase === 'manual') {
      router.replace({
        pathname: '/measure/[scanId]',
        params: {
          scanId: NEW_SCAN_ID,
          mode: 'manual',
          leg: state.leg,
          ...(session ? { pairId: session.pairId } : {}),
        },
      });
    }
  }, [state.phase, state.leg, session, router]);

  switch (state.phase) {
    case 'unsupported':
      return (
        <Screen head={<Back />}>
          <UnavailableNotice reason={state.unavailableReason} />
        </Screen>
      );
    case 'ready':
      return (
        <ReadySection
          state={state}
          consent={consent}
          onConsent={setConsent}
          onStart={start}
          onChoosePhotoMode={choosePhotoMode}
        />
      );
    case 'capturing':
      return <CapturingSection state={state} />;
    case 'reconstructing':
      return <ReconstructingSection state={state} />;
    case 'done':
    case 'uploading':
      return <UploadingSection state={state} />;
    case 'uploaded':
      return <UploadedSection state={state} pairComplete={pairComplete} onNextLeg={startNextLeg} />;
    case 'upload_failed':
      return <UploadFailedSection state={state} onRetry={retryUpload} onRescan={start} />;
    case 'failed':
      return <FailedSection state={state} onRetry={start} />;
    default:
      return (
        <Screen>
          <LoadingState label="Checking this phone" />
        </Screen>
      );
  }
}

// ---------------------------------------------------------------------------
// Phase sections
// ---------------------------------------------------------------------------

const LEG_TITLE: Record<Leg, string> = { L: 'Left leg', R: 'Right leg' };
const LEG_STEP: Record<Leg, number> = { L: 1, R: 2 };

function LegHeader({ state, title }: { state: CaptureFlowState; title?: string }) {
  const { leg, session } = state;
  // Scanning one leg again is a single step, so it has no step bar.
  const oneLeg = session?.legs.length === 1;
  return (
    <>
      {!oneLeg && <StepBar step={LEG_STEP[leg]} total={LEG_ORDER.length} />}
      <Heading level="display">{title ?? LEG_TITLE[leg]}</Heading>
      <View style={{ height: spacing.lg }} />
    </>
  );
}

/** Photos mode steps per answer to "Is someone helping you?". */
const PHOTO_STEPS: Record<PhotoCaptureMode, string[]> = {
  solo: [
    'Sit on a chair, foot flat on the floor, shin upright, other leg moved out of the way.',
    'Point the phone at the floor near your foot for a moment, then point the circle at the front of your shin, halfway up, and tap.',
    'Move the phone to each dot on the map and hold still. It takes five photos by itself: the front, then the inner side, then the outer side.',
  ],
  // Read by the helper holding the phone, so "the leg", never "your leg"
  // (SCAN-V3-PLAN.md 5.3).
  helper: [
    'The player sits or stands still.',
    'Point the circle at the front of the shin, halfway up, and tap.',
    "Walk one slow, full circle around the leg at arm's length.",
  ],
};

const PHOTO_TITLE: Record<PhotoCaptureMode, string> = {
  solo: 'Five photos around the front of your leg',
  helper: 'One slow circle around the leg',
};

const PHOTO_TARGET: Record<PhotoCaptureMode, string> = {
  solo: 'Each photo shows the whole lower leg, from the floor to above the knee.',
  helper: 'Done unlocks once the ring is almost full.',
};

/** The LiDAR scan. Read before the camera opens, so it says the whole job once. */
const SCAN_TIPS = [
  'Bare leg: sock off, shorts on or trousers above the knee.',
  'Foot flat on the floor. Keep the leg still.',
  'Point the phone at the shin and move slowly from one side to the other.',
];

function Back() {
  return (
    <View style={styles.back}>
      <BackButton />
    </View>
  );
}

function ReadySection({
  state,
  consent,
  onConsent,
  onStart,
  onChoosePhotoMode,
}: {
  state: CaptureFlowState;
  consent: ScanConsent | null;
  onConsent: (consent: ScanConsent | null) => void;
  onStart: () => void;
  onChoosePhotoMode: (mode: PhotoCaptureMode | null) => void;
}) {
  const { mode, photoMode, session, leg } = state;
  const asked = consent !== null;

  if (mode === 'photos' && photoMode !== null) {
    return (
      <Screen
        head={<Back />}
        footer={
          <>
            <Button disabled={!asked} onPress={onStart}>
              Start
            </Button>
            <Button
              variant="text"
              onPress={() => onChoosePhotoMode(photoMode === 'helper' ? 'solo' : 'helper')}
            >
              {photoMode === 'helper' ? 'I am on my own instead' : 'Someone is helping me instead'}
            </Button>
          </>
        }
      >
        <LegHeader state={state} />
        <Heading level="h2">{PHOTO_TITLE[photoMode]}</Heading>
        <Steps steps={PHOTO_STEPS[photoMode]} />
        <Body color={colors.textSecondary}>
          {photoMode === 'solo'
            ? 'Shorts on or trousers rolled above the knee, and good light.'
            : 'Shorts on or trousers rolled up, good light, and a patterned sock or a few pen dots on the shin.'}{' '}
          {PHOTO_TARGET[photoMode]}
        </Body>
      </Screen>
    );
  }

  const photos = mode === 'photos';
  const first = session === null || session.legs[0] === leg;
  const both = (session?.legs.length ?? 1) > 1;
  return (
    <Screen
      head={<Back />}
      footer={
        photos ? (
          <>
            <Button disabled={!asked} onPress={() => onChoosePhotoMode('solo')}>
              I am on my own
            </Button>
            <Button variant="outline" disabled={!asked} onPress={() => onChoosePhotoMode('helper')}>
              Someone is helping
            </Button>
          </>
        ) : (
          <Button disabled={!asked} onPress={onStart}>
            {`Scan ${LEG_TITLE[leg].toLowerCase()}`}
          </Button>
        )
      }
    >
      <Heading level="display">{both && first ? 'Scan both legs' : LEG_TITLE[leg]}</Heading>
      {both && first && (
        <Body color={colors.textSecondary} style={styles.under}>
          Left first, then right. You can do it on your own.
        </Body>
      )}
      <Steps steps={photos ? PHOTO_TIPS : SCAN_TIPS} />
      {consent === null && (
        <ListGroup
          title="Whose legs are they?"
          footnote="Under 18? A parent or guardian answers this and stays for the scan."
        >
          {SCAN_SUBJECTS.map((subject) => (
            <ListRow
              key={subject.id}
              label={subject.label}
              detail={subject.detail}
              icon={null}
              accessibilityRole="radio"
              accessibilityState={{ checked: false }}
              onPress={() => onConsent(giveConsent(subject.id, new Date()))}
            />
          ))}
        </ListGroup>
      )}
      {asked && (
        <ListGroup>
          <ListRow
            label="Whose legs"
            value={SCAN_SUBJECTS.find((s) => s.id === consent.subject)?.label}
            icon="edit-2"
            accessibilityHint="Change whose legs you are scanning"
            onPress={() => onConsent(null)}
          />
        </ListGroup>
      )}
    </Screen>
  );
}

const PHOTO_TIPS = [
  'Shorts on or trousers rolled above the knee, and good light.',
  'On your own, sit on a chair for five photos. A helper can walk all the way around.',
];

function Steps({ steps }: { steps: readonly string[] }) {
  return (
    <View style={styles.steps}>
      {steps.map((step, i) => (
        <View key={step} style={styles.step}>
          <Heading level="h3" color={colors.action} style={styles.stepNum}>
            {i + 1}
          </Heading>
          <Body style={styles.stepText}>{step}</Body>
        </View>
      ))}
    </View>
  );
}

/** Short instruction per native capture state, shown while the guided UI runs.
 * "The leg", not "your leg": the person holding the phone may be a helper. */
const CAPTURE_STATE_COPY: Record<CaptureState, string> = {
  initializing: 'Starting the camera.',
  ready: 'Point at the shin.',
  detecting: 'Finding the leg. Keep it in the middle.',
  capturing: 'Move slowly around the leg.',
  finishing: 'Hold steady.',
  completed: 'Done.',
  cancelled: 'Cancelled.',
  failed: 'Something went wrong.',
};

function CapturingSection({ state }: { state: CaptureFlowState }) {
  return (
    <Screen>
      <LegHeader state={state} />
      <View accessibilityLiveRegion="polite">
        <Heading level="h2">{CAPTURE_STATE_COPY[state.captureState ?? 'initializing']}</Heading>
      </View>
    </Screen>
  );
}

function ReconstructingSection({ state }: { state: CaptureFlowState }) {
  const percent = Math.round(state.progress * 100);
  return (
    <Screen>
      <LegHeader state={state} title="Building your model" />
      <Heading level="display" color={colors.brick[500]}>
        {percent}%
      </Heading>
      <View style={{ height: spacing.md }} />
      <ProgressBar fraction={state.progress} />
      <View style={{ height: spacing.md }} />
      <Body color={colors.textSecondary}>Keep the app open.</Body>
    </Screen>
  );
}

/** Covers both the transient 'done' phase and 'uploading' so there is no flicker between them. */
function UploadingSection({ state }: { state: CaptureFlowState }) {
  return (
    <Screen>
      <LegHeader state={state} title="Saving" />
      <ActivityIndicator size="large" color={colors.textPrimary} style={styles.spinner} />
      <View style={{ height: spacing.lg }} />
      <Body color={colors.textSecondary}>Uploading your scan. Keep the app open.</Body>
    </Screen>
  );
}

/**
 * A leg finished. Before the last leg: an interstitial with Continue. After it:
 * a brief state before the router opens the pair, or with no backend a plain
 * finished message.
 */
function UploadedSection({
  state,
  pairComplete,
  onNextLeg,
}: {
  state: CaptureFlowState;
  pairComplete: boolean;
  onNextLeg: () => void;
}) {
  if (!pairComplete) {
    return (
      <Screen footer={<Button onPress={onNextLeg}>Scan right leg</Button>}>
        <LegHeader state={state} title={`${LEG_TITLE[state.leg]} done`} />
        <Heading level="h2">Now the right one, the same way</Heading>
        <OfflineLegNote state={state} />
      </Screen>
    );
  }
  if (!hasSupabaseConfig()) {
    return (
      <Screen>
        <Heading level="display">Both legs done</Heading>
        <OfflineLegNote state={state} />
      </Screen>
    );
  }
  const oneLeg = state.session?.legs.length === 1;
  return (
    <Screen>
      <Heading level="display">
        {oneLeg ? `${LEG_TITLE[state.leg]} saved` : 'Both legs saved'}
      </Heading>
      <View style={{ height: spacing.lg }} />
      <ActivityIndicator color={colors.textPrimary} accessibilityLabel="Opening your scan" />
    </Screen>
  );
}

/**
 * No backend configured (local dev builds only): nothing was uploaded, so
 * offer to share each leg's OBJ off the phone. Never shown with a backend.
 */
function OfflineLegNote({ state }: { state: CaptureFlowState }) {
  const objPath = state.result?.objPath;
  if (hasSupabaseConfig()) {
    return null;
  }
  if (state.photoCapture || !objPath) {
    return (
      <Body color={colors.textSecondary} style={styles.offline}>
        Not uploaded: this build has no server.
      </Body>
    );
  }
  return (
    <>
      <Body color={colors.textSecondary} style={styles.offline}>
        Not uploaded: this build has no server.
      </Body>
      <View style={{ height: spacing.md }} />
      <Button
        variant="outline"
        onPress={() =>
          Share.share({ url: objPath.startsWith('file://') ? objPath : `file://${objPath}` })
        }
      >
        Share scan file
      </Button>
    </>
  );
}

function UploadFailedSection({
  state,
  onRetry,
  onRescan,
}: {
  state: CaptureFlowState;
  onRetry: () => void;
  onRescan: () => void;
}) {
  return (
    <Screen
      footer={
        <>
          {/* Retry uploads the same capture (no rescan): idempotent, reuses the scan id. */}
          <Button onPress={onRetry}>Retry upload</Button>
          <Button variant="text" onPress={onRescan}>
            Scan again
          </Button>
        </>
      }
    >
      <Heading level="display" color={colors.danger}>
        Upload failed
      </Heading>
      <View style={{ height: spacing.md }} />
      <Body>
        {state.uploadError
          ? uploadErrorMessage(state.uploadError)
          : 'Something went wrong saving the scan.'}
      </Body>
      {state.uploadError && <ErrorCode code={state.uploadError.code} />}
    </Screen>
  );
}

function FailedSection({ state, onRetry }: { state: CaptureFlowState; onRetry: () => void }) {
  return (
    <Screen footer={<Button onPress={onRetry}>Try again</Button>}>
      <Heading level="display" color={colors.danger}>
        Scan failed
      </Heading>
      <View style={{ height: spacing.md }} />
      <Body>{state.error ? captureErrorMessage(state.error) : 'Something went wrong.'}</Body>
      {state.error && <ErrorCode code={state.error.code} />}
    </Screen>
  );
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

/** Kept as a tiny caption so support can match a report to a cause. */
function ErrorCode({ code }: { code: string }) {
  return (
    <Body variant="caption" color={colors.textTertiary} style={styles.code}>
      Code: {code}
    </Body>
  );
}

/** Determinate progress: a flat brick fill on a brown-tinted track, no glow. */
function ProgressBar({ fraction }: { fraction: number }) {
  const percent = Math.max(0, Math.min(100, Math.round(fraction * 100)));
  return (
    <View
      style={styles.progressTrack}
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: percent }}
    >
      <View style={[styles.progressFill, { width: `${percent}%` }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  spinner: { alignSelf: 'flex-start' },
  offline: { marginTop: spacing.md },
  code: { marginTop: spacing.md },
  back: { marginBottom: spacing.lg },
  under: { marginTop: spacing.sm },
  steps: { marginTop: spacing.lg, marginBottom: spacing.xl, gap: spacing.md },
  step: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.md },
  stepNum: { width: spacing.lg },
  stepText: { flex: 1 },
  progressTrack: {
    height: 8,
    backgroundColor: colors.border,
    borderRadius: radius,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: colors.action,
  },
});
