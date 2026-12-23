import type { DesignMesh } from '@forms/shared/guardDesign';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { Component, Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { useReducedMotion } from '../hooks/useMotion';
import { useScrollLock } from '../hooks/useScrollLock';
import type { GuardPaint } from '../lib/guardColors';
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
  /** Called while the legs are being turned by hand. */
  onTurned?: () => void;
  style?: StyleProp<ViewStyle>;
}

const PLAIN: GuardPaint = {};
const NOTHING = { top: 0, bottom: 0 };
const TURN_STEP = Math.PI / 4;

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
  style,
}: LegViewerProps) {
  const [gl, setGl] = useState<GlStatus>('checking');
  const reduced = useReducedMotion();
  const scrollLock = useScrollLock();
  const control = useRef<ViewerControl>({ orbit: restingOrbit(), invalidate: () => {} });
  useEffect(() => {
    setGl(detectGl() ? 'available' : 'unavailable');
  }, []);

  function act(action: string) {
    const c = control.current;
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
        gl === 'available'
          ? [
              { name: 'left', label: 'Turn left' },
              { name: 'right', label: 'Turn right' },
              { name: 'reset', label: 'Reset view' },
            ]
          : undefined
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
