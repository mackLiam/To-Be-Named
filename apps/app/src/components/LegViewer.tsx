import { requireOptionalNativeModule } from 'expo-modules-core';
import { Component, Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { useReducedMotion } from '../hooks/useMotion';
import { PHOTO_COLORS, type GuardColors } from '../lib/guardColors';
import type { FittedGuard } from '../lib/guardGeometry';
import { RESTING_YAW } from '../lib/viewerMotion';
import type { Orbit } from './LegViewerScene';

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
  fit: FittedGuard;
  /** What the picture shows, in words. */
  label: string;
  /** The guard's colors; change them freely, nothing remounts. */
  paint?: GuardColors;
  /** Play the entrance. Skipped when the phone asks for reduced motion. */
  intro?: boolean;
  /** Drawn instead when this device has no 3D. */
  fallback?: ReactNode;
  style?: StyleProp<ViewStyle>;
}

const TURN_STEP = Math.PI / 4;

/** A leg, and the guard on it, that turns under a sideways drag. */
export function LegViewer({
  fit,
  label,
  paint = PHOTO_COLORS,
  intro = false,
  fallback = null,
  style,
}: LegViewerProps) {
  const [gl, setGl] = useState<GlStatus>('checking');
  const reduced = useReducedMotion();
  const orbit = useRef<Orbit>({ yaw: RESTING_YAW, target: null, invalidate: () => {} });
  useEffect(() => {
    setGl(detectGl() ? 'available' : 'unavailable');
  }, []);

  function turn(by: number) {
    const o = orbit.current;
    o.target = (o.target ?? o.yaw) + by;
    o.invalidate();
  }

  return (
    <View
      style={[styles.fill, style]}
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      accessibilityActions={
        gl === 'available'
          ? [
              { name: 'left', label: 'Turn left' },
              { name: 'right', label: 'Turn right' },
            ]
          : undefined
      }
      onAccessibilityAction={(event) =>
        turn(event.nativeEvent.actionName === 'left' ? -TURN_STEP : TURN_STEP)
      }
    >
      {gl === 'unavailable' ? fallback : null}
      {gl === 'available' && reduced !== null ? (
        <GlBoundary fallback={fallback}>
          <Suspense fallback={null}>
            <LegViewerScene fit={fit} paint={paint} orbit={orbit} intro={intro && !reduced} />
          </Suspense>
        </GlBoundary>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
