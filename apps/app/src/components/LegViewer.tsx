import type { DesignMesh } from '@forms/shared/guardDesign';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { Component, Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { useReducedMotion } from '../hooks/useMotion';
import { useScrollLock } from '../hooks/useScrollLock';
import type { GuardPaint } from '../lib/guardColors';
import { AS_DESIGNED, movedBy, stepSize, type Placement } from '../lib/placement';
import { restingOrbit, sentHome, type Focus } from '../lib/viewerMotion';
import type { Legs, ViewerControl } from './LegViewerScene';

// three.js and @react-three/fiber load only when this mounts with GL
// available (SCAN-V3-PLAN.md 7.6): the scene module is the only importer.
const LegViewerScene = lazy(() => import('./LegViewerScene'));

type GlStatus = 'checking' | 'available' | 'unavailable';

// Checked after mount: web output is statically rendered in Node, where
// there is no document. A dev client built before expo-gl was added has no
// ExpoGL native module, and importing expo-gl there would throw.
function detectGl(): boolean {
  if (Platform.OS === 'web') {
    try {
      const canvas = document.createElement('canvas');
      return Boolean(canvas.getContext('webgl2') ?? canvas.getContext('webgl'));
    } catch {
      return false;
    }
  }
  return requireOptionalNativeModule('ExpoGL') !== null;
}

interface BoundaryProps {
  fallback: ReactNode;
  children: ReactNode;
}

// Catches a failed chunk load or GL context error. Never logs: the error
// may carry leg geometry.
class GlBoundary extends Component<BoundaryProps, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export interface LegViewerProps {
  /** One leg, or a pair standing side by side. */
  legs: Legs;
  /** The leg to move in on. */
  focus?: Focus;
  /** Points of this view covered by controls; the legs stay clear of them. */
  covered?: { top: number; bottom: number };
  /** What the picture shows, in words. */
  label: string;
  /** The guard they wear. Change it freely: it is swapped, nothing remounts. */
  design?: readonly DesignMesh[] | null;
  /** Show the guard by itself. The leg only gives it its shape. */
  alone?: boolean;
  /** The colors of its parts. */
  paint?: GuardPaint;
  /** Play the entrance. Skipped when the phone asks for reduced motion. */
  intro?: boolean;
  /** Drawn instead when this device has no 3D. */
  fallback?: ReactNode;
  /** Where the guards sit, both legs alike. */
  placement?: Placement;
  /** Hold the view still: drags move the guards and a pinch sizes them. */
  adjusting?: boolean;
  /** Called when the customer lets go of the guards. */
  onPlaced?: (placement: Placement) => void;
  /** Called while the legs are being turned by hand. */
  onTurned?: () => void;
  style?: StyleProp<ViewStyle>;
}

const PLAIN: GuardPaint = {};
const NOTHING = { top: 0, bottom: 0 };
const TURN_STEP = Math.PI / 4;
/** Leg lengths. */
const MOVE_STEP = 0.02;
const TURN_ACTIONS = [
  { name: 'left', label: 'Turn left' },
  { name: 'right', label: 'Turn right' },
  { name: 'reset', label: 'Reset view' },
];
const PLACE_ACTIONS = [
  { name: 'up', label: 'Move guards up' },
  { name: 'down', label: 'Move guards down' },
  { name: 'larger', label: 'Make guards larger' },
  { name: 'smaller', label: 'Make guards smaller' },
];

/** Legs wearing their guards, to spin, tilt and pinch. */
export function LegViewer({
  legs,
  focus = 'both',
  covered = NOTHING,
  label,
  design = null,
  alone = false,
  paint = PLAIN,
  intro = false,
  fallback = null,
  onTurned,
  placement = AS_DESIGNED,
  adjusting = false,
  onPlaced,
  style,
}: LegViewerProps) {
  const [gl, setGl] = useState<GlStatus>('checking');
  const reduced = useReducedMotion();
  const scrollLock = useScrollLock();
  const control = useRef<ViewerControl>({
    orbit: restingOrbit(),
    placement,
    moving: false,
    perPoint: 0,
    invalidate: () => {},
  });
  useEffect(() => {
    setGl(detectGl() ? 'available' : 'unavailable');
  }, []);

  useEffect(() => {
    const c = control.current;
    if (c.moving || c.placement === placement) return;
    c.placement = placement;
    c.invalidate();
  }, [placement]);
  useEffect(() => {
    if (!adjusting) return;
    const c = control.current;
    // The view stays where it was turned to, unless that hides the shins.
    c.orbit = Math.cos(c.orbit.yaw) < 0.5 ? sentHome(c.orbit) : { ...c.orbit, spin: 0 };
    c.invalidate();
  }, [adjusting]);

  function act(action: string) {
    const c = control.current;
    if (adjusting) {
      const p = c.placement;
      if (action === 'larger' || action === 'smaller') {
        onPlaced?.(stepSize(p, action === 'larger' ? 1 : -1));
      } else {
        onPlaced?.(movedBy(p, 0, action === 'up' ? -MOVE_STEP : MOVE_STEP, 1, 1));
      }
      return;
    }
    const from = c.orbit.target ?? c.orbit;
    c.orbit =
      action === 'reset'
        ? sentHome(c.orbit)
        : {
            ...c.orbit,
            spin: 0,
            target: {
              yaw: from.yaw + (action === 'left' ? -TURN_STEP : TURN_STEP),
              pitch: from.pitch,
              zoom: from.zoom,
            },
          };
    c.invalidate();
  }

  return (
    <View
      {...(gl === 'available' && scrollLock)}
      style={[styles.fill, gl === 'available' && styles.ownTouches, style]}
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      accessibilityActions={
        gl === 'available' ? (adjusting ? PLACE_ACTIONS : TURN_ACTIONS) : undefined
      }
      onAccessibilityAction={(event) => act(event.nativeEvent.actionName)}
    >
      {gl === 'unavailable' ? fallback : null}
      {gl === 'available' && reduced !== null ? (
        <GlBoundary fallback={fallback}>
          <Suspense fallback={null}>
            <LegViewerScene
              legs={legs}
              focus={focus}
              covered={covered}
              design={design}
              alone={alone}
              paint={paint}
              control={control}
              intro={intro && !reduced}
              still={reduced}
              onTurned={onTurned}
              adjusting={adjusting}
              onPlaced={onPlaced}
            />
          </Suspense>
        </GlBoundary>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // Web only: the browser must not scroll the page with a finger that is turning.
  ownTouches: Platform.select({ web: { touchAction: 'none' } as ViewStyle, default: {} }),
});
