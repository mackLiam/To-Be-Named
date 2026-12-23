import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { PanResponder, StyleSheet, View } from 'react-native';
import { BufferAttribute, BufferGeometry, type Group } from 'three';

import type { GuardColors } from '../lib/guardColors';
import type { FittedGuard } from '../lib/guardGeometry';
import type { TriangleMesh } from '../lib/legGeometry';
import { INTRO_MS, introAt, isSidewaysDrag, RESTING_YAW, yawToward } from '../lib/viewerMotion';
import { colors } from '../theme/tokens';

// Loaded only through React.lazy in LegViewer.tsx. On native, Metro resolves
// @react-three/fiber to its expo-gl build; on web, to the DOM build.

const RADIANS_PER_PX = 0.01;
// Looking slightly down on the leg shows the guard's top edge and thickness.
const TILT = 0.14;

/** Shared with LegViewer, so its accessibility actions can turn the leg. */
export interface Orbit {
  yaw: number;
  /** Set to glide there; a drag clears it. */
  target: number | null;
  invalidate: () => void;
}

interface SceneProps {
  fit: FittedGuard;
  paint: GuardColors;
  orbit: RefObject<Orbit>;
  /** Play the entrance once. */
  intro: boolean;
}

function useBufferGeometry(mesh: TriangleMesh): BufferGeometry {
  const geometry = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(mesh.positions, 3));
    g.setAttribute('normal', new BufferAttribute(mesh.normals, 3));
    g.setIndex(new BufferAttribute(mesh.indices, 1));
    return g;
  }, [mesh]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return geometry;
}

// Lambert, not Standard: expo-gl draws nothing for the physical material.
function Part({ mesh, color }: { mesh: TriangleMesh; color: string }) {
  const geometry = useBufferGeometry(mesh);
  return (
    <mesh geometry={geometry}>
      <meshLambertMaterial color={color} />
    </mesh>
  );
}

function Leg({ fit, paint, orbit, intro }: SceneProps) {
  const turn = useRef<Group>(null);
  const guard = useRef<Group>(null);
  const elapsed = useRef(intro ? 0 : INTRO_MS);
  const started = useRef(false);
  const invalidate = useThree((s) => s.invalidate);

  useEffect(() => {
    orbit.current.invalidate = () => invalidate();
    invalidate();
  }, [fit, invalidate, orbit]);

  useFrame((_, delta) => {
    const o = orbit.current;
    if (elapsed.current < INTRO_MS) {
      // Real time, so a slow phone drops frames instead of dragging. The first
      // frame's delta is the time spent loading, so it does not count.
      if (started.current) elapsed.current += delta * 1000;
      started.current = true;
      const frame = introAt(elapsed.current);
      o.yaw = frame.yaw;
      turn.current?.scale.setScalar(frame.scale);
      guard.current?.position.set(0, frame.guardOffsetMm, 0);
      if (guard.current) guard.current.visible = frame.guardVisible;
      invalidate();
    } else if (o.target !== null) {
      o.yaw = yawToward(o.yaw, o.target, delta);
      if (o.yaw === o.target) o.target = null;
      invalidate();
    }
    turn.current?.rotation.set(TILT, o.yaw, 0);
  });

  // The only mm to scene-unit conversion: the leg becomes 1 unit tall,
  // centred on the origin. Frame z-up/y-anterior maps to three's y-up with
  // the shin facing the camera (+z), a proper rotation (no mirroring).
  return (
    <group ref={turn}>
      <group rotation={[0, Math.PI, 0]}>
        <group rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.5, 0]} scale={1 / fit.legLengthMm}>
          <Part mesh={fit.leg} color={colors.modelLeg} />
          {fit.guard && (
            <group ref={guard}>
              <Part mesh={fit.guard.liner} color={paint.liner} />
              <Part mesh={fit.guard.shell} color={paint.shell} />
            </group>
          )}
        </group>
      </group>
    </group>
  );
}

export default function LegViewerScene({ fit, paint, orbit, intro }: SceneProps) {
  const startYaw = useRef(RESTING_YAW);

  const responder = useMemo(
    () =>
      PanResponder.create({
        // Sideways drags turn the leg; anything steeper is the page scrolling.
        onMoveShouldSetPanResponderCapture: (_, g) => isSidewaysDrag(g.dx, g.dy),
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          orbit.current.target = null;
          startYaw.current = orbit.current.yaw;
        },
        onPanResponderMove: (_, g) => {
          orbit.current.yaw = startYaw.current + g.dx * RADIANS_PER_PX;
          orbit.current.invalidate();
        },
      }),
    [orbit],
  );

  return (
    <View style={styles.fill} {...responder.panHandlers}>
      <Canvas flat frameloop="demand" camera={{ position: [0, 0, 2.25], fov: 32 }}>
        <color attach="background" args={[colors.surfaceDark]} />
        <ambientLight intensity={1.2} />
        <directionalLight position={[-2.2, 1.6, 1.8]} intensity={2.6} />
        <directionalLight position={[2.6, 0.6, 0.4]} intensity={1.1} />
        <Leg fit={fit} paint={paint} orbit={orbit} intro={intro} />
      </Canvas>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
