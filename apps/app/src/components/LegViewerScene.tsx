import type { DesignMesh } from '@forms/shared/guardDesign';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { PanResponder, StyleSheet, View, type GestureResponderEvent } from 'react-native';
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  type Group,
  type MeshLambertMaterial,
  type PerspectiveCamera,
} from 'three';

import { CLEAT_DROP, CLEAT_PARTS, type CleatPart } from '../lib/cleat';
import { DEFAULT_TEMPLATE } from '../lib/fitPreview';
import { partPaint, type GuardPaint } from '../lib/guardColors';
import { dressLeg, guardMiddle, type FittedLeg, type GuardPart } from '../lib/guardGeometry';
import type { TriangleMesh } from '../lib/legGeometry';
import type { LegSide } from '../lib/legShape';
import {
  dragged,
  flicked,
  frameFor,
  glide,
  INTRO_MS,
  introAt,
  isDrag,
  legSpread,
  pinched,
  restingTurn,
  sentHome,
  stepOrbit,
  SWAP_MS,
  swapAt,
  type Focus,
  type Orbit,
} from '../lib/viewerMotion';
import { colors } from '../theme/tokens';

// Loaded only through React.lazy in LegViewer.tsx. On native, Metro resolves
// @react-three/fiber to its expo-gl build; on web, to the DOM build.

export type Legs = Partial<Record<LegSide, FittedLeg>>;

/** Shared with LegViewer, so its accessibility actions can turn the legs. */
export interface ViewerControl {
  orbit: Orbit;
  invalidate: () => void;
}

interface SceneProps {
  legs: Legs;
  focus: Focus;
  /** The guard they wear; null for bare legs. */
  design: readonly DesignMesh[] | null;
  paint: GuardPaint;
  /** Show the guard by itself, without the leg it is shaped on. */
  alone: boolean;
  /** Points covered by controls at the top and bottom edge. */
  covered: { top: number; bottom: number };
  control: RefObject<ViewerControl>;
  /** Play the entrance once. */
  intro: boolean;
  /** Reduced motion: every change lands at once, and a flick does not coast. */
  still: boolean;
  onTurned?: () => void;
}

/** Long lens: a wide one swells whatever is nearest, which is the foot. */
const FOV = 16;
const SIDES = ['R', 'L'] as const;
/** A guard by itself, with room to turn. */
const GUARD_VIEW = {
  from: CLEAT_DROP + DEFAULT_TEMPLATE.bottom - 0.05,
  to: CLEAT_DROP + DEFAULT_TEMPLATE.top + 0.05,
  width: 0.5,
};
/** Below this a fading leg is gone. */
const GONE = 0.02;

type Mesh = Omit<TriangleMesh, 'indices'> & Partial<Pick<TriangleMesh, 'indices'>>;

function useBufferGeometry(
  mesh: Mesh & { alpha?: Float32Array; shade?: Float32Array },
): BufferGeometry {
  const geometry = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(mesh.positions, 3));
    g.setAttribute('normal', new BufferAttribute(mesh.normals, 3));
    if (mesh.alpha) {
      const { alpha, shade } = mesh;
      const rgba = new Float32Array(alpha.length * 4);
      alpha.forEach((a, i) => {
        rgba.fill(shade?.[i] ?? 1, i * 4, i * 4 + 3);
        rgba[i * 4 + 3] = a;
      });
      g.setAttribute('color', new BufferAttribute(rgba, 4));
    } else if (mesh.shade) g.setAttribute('color', new BufferAttribute(mesh.shade, 3));
    if (mesh.indices) g.setIndex(new BufferAttribute(mesh.indices, 1));
    return g;
  }, [mesh]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return geometry;
}

/** A flat disc on the floor that fades to nothing at its rim. */
function Glow({
  color,
  peak,
  size,
  lift,
}: {
  color: string;
  peak: number;
  size: [number, number];
  lift: number;
}) {
  const geometry = useMemo(() => {
    const [around, out] = [40, 12];
    const positions: number[] = [];
    const rgba: number[] = [];
    const indices: number[] = [];
    const { r, g, b } = new Color(color);
    for (let i = 0; i <= out; i++) {
      const s = i / out;
      for (let j = 0; j < around; j++) {
        const a = (2 * Math.PI * j) / around;
        positions.push(s * Math.cos(a), 0, -s * Math.sin(a));
        rgba.push(r, g, b, peak * (1 - s * s) ** 2);
        if (i === out) continue;
        const [p, q] = [i * around + j, i * around + ((j + 1) % around)];
        indices.push(p, p + around, q + around, p, q + around, q);
      }
    }
    const mesh = new BufferGeometry();
    mesh.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
    mesh.setAttribute('color', new BufferAttribute(new Float32Array(rgba), 4));
    mesh.setIndex(indices);
    return mesh;
  }, [color, peak]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <mesh geometry={geometry} scale={[size[0], 1, size[1]]} position={[0, lift, 0]}>
      <meshBasicMaterial vertexColors transparent depthWrite={false} />
    </mesh>
  );
}

function Leg({
  side,
  fit,
  scale,
  focus,
  design,
  paint,
  entrance,
  still,
  alone,
}: Pick<SceneProps, 'focus' | 'design' | 'paint' | 'still' | 'alone'> & {
  side: LegSide;
  fit: FittedLeg;
  scale: number;
  entrance: RefObject<ReturnType<typeof introAt>>;
}) {
  const stand = useRef<Group>(null);
  const spin = useRef<Group>(null);
  const guard = useRef<Group>(null);
  const skin = useRef<MeshLambertMaterial>(null);
  const boot = useRef(new Map<string, MeshLambertMaterial>());
  const painted = useRef(new Map<string, MeshLambertMaterial>());
  // What the leg has on now. It follows `design` halfway through the swap.
  const [worn, setWorn] = useState(design);
  const swap = useRef({ to: design, ms: SWAP_MS });
  const parts = useMemo(() => (worn ? dressLeg(fit, worn) : []), [fit, worn]);
  const wants = {
    turn: restingTurn(focus, side),
    shown: focus === 'both' || focus === side ? 1 : 0,
  };
  const now = useRef(wants);
  const invalidate = useThree((s) => s.invalidate);
  const leg = useBufferGeometry(fit.leg);
  const [aside, forward] = alone ? guardMiddle(fit) : [0, 0];

  useEffect(() => invalidate(), [focus, paint, fit, design, worn, invalidate]);

  useFrame((_, delta) => {
    const at = now.current;
    now.current = still
      ? wants
      : { turn: glide(at.turn, wants.turn, delta), shown: glide(at.shown, wants.shown, delta) };
    const { turn, shown } = now.current;
    if (turn !== wants.turn || shown !== wants.shown) invalidate();

    const { scale: grown, guardOffsetMm, guardVisible } = entrance.current;
    if (stand.current) stand.current.visible = shown > GONE;
    spin.current?.rotation.set(0, turn, 0);
    spin.current?.scale.setScalar(grown);
    guard.current?.position.set(0, guardOffsetMm, 0);
    if (guard.current) guard.current.visible = guardVisible;
    if (skin.current) skin.current.opacity = shown;
    boot.current.forEach((material) => (material.opacity = shown));

    const s = swap.current;
    if (s.to !== design) {
      swap.current = { to: design, ms: 0 };
      invalidate();
    } else if (s.ms < SWAP_MS) {
      // Nothing to lift off a bare leg, and no motion when it is unwanted.
      s.ms = still || !worn ? SWAP_MS : s.ms + Math.min(delta * 1000, 50);
      invalidate();
    }
    const change = swapAt(swap.current.ms);
    if (change.incoming && worn !== design) setWorn(design);
    if (swap.current.ms < SWAP_MS) guard.current?.position.set(0, change.offsetMm, 0);
    parts.forEach(({ id }, i) => {
      const material = painted.current.get(id);
      if (!material) return;
      // The colors are the next guard's from the moment it is picked.
      if (worn === design) material.color.set(partPaint(paint, id, i));
      material.opacity = shown * (worn === design || !change.incoming ? change.opacity : 0);
    });
  });

  // The only mm to scene-unit conversion. Frame z-up/y-anterior maps to three's
  // y-up with the shin facing the camera (+z), a proper rotation (no mirroring).
  return (
    <group ref={stand}>
      {!alone && <Glow color="#000000" peak={0.8} size={[0.3, 0.36]} lift={0.001} />}
      <group ref={spin} position={[0, -fit.leg.soleMm * scale, 0]}>
        <group rotation={[0, Math.PI, 0]}>
          <group
            rotation={[-Math.PI / 2, 0, 0]}
            position={[-aside * scale, 0, forward * scale]}
            scale={scale}
          >
            <group ref={guard}>
              {parts.map((part) => (
                <Part key={part.id} part={part} painted={painted} />
              ))}
            </group>
            <group visible={!alone}>
              <mesh geometry={leg}>
                <meshLambertMaterial ref={skin} color={colors.clay} vertexColors transparent />
              </mesh>
              {CLEAT_PARTS.map((part) => (
                <BootPart key={part} part={part} mesh={fit.leg.cleat[part]} boot={boot} />
              ))}
            </group>
          </group>
        </group>
      </group>
    </group>
  );
}

const CLEAT_COLORS: Record<CleatPart, string> = {
  upper: colors.cleat,
  eyestay: colors.cleat,
  collar: colors.cleatTrim,
  heel: colors.cleat,
  tongue: colors.cleatTongue,
  laces: colors.cleat,
  sole: colors.cleatTrim,
  studs: colors.cleatTrim,
};

function BootPart({
  part,
  mesh,
  boot,
}: {
  part: CleatPart;
  mesh: TriangleMesh;
  boot: RefObject<Map<string, MeshLambertMaterial>>;
}) {
  return (
    <mesh geometry={useBufferGeometry(mesh)}>
      <meshLambertMaterial
        transparent
        color={CLEAT_COLORS[part]}
        ref={(material) => {
          if (material) boot.current.set(part, material);
          else boot.current.delete(part);
        }}
      />
    </mesh>
  );
}

// Lambert, not Standard: expo-gl draws nothing for the physical material.
function Part({
  part,
  painted,
}: {
  part: GuardPart;
  painted: RefObject<Map<string, MeshLambertMaterial>>;
}) {
  return (
    <mesh geometry={useBufferGeometry(part)}>
      <meshLambertMaterial
        transparent
        vertexColors
        ref={(material) => {
          if (!material) return;
          painted.current.set(part.id, material);
          return () => {
            painted.current.delete(part.id);
          };
        }}
      />
    </mesh>
  );
}

function Legs3D(props: SceneProps) {
  const { legs, focus, design, paint, covered, control, intro, still, alone } = props;
  const shown = SIDES.flatMap((side) => {
    const fit = legs[side];
    return fit ? [{ side, fit }] : [];
  });
  const pair = shown.length === 2;
  // One scale for both, so a longer leg is drawn longer.
  const scale = 1 / Math.max(...shown.map(({ fit }) => fit.legLengthMm));
  const turntable = useRef<Group>(null);
  const middle = useRef<Group>(null);
  const elapsed = useRef(intro ? 0 : INTRO_MS);
  const started = useRef(false);
  const entrance = useRef(introAt(elapsed.current));
  const invalidate = useThree((s) => s.invalidate);
  const camera = useThree((s) => s.camera) as PerspectiveCamera;
  const { width, height } = useThree((s) => s.size);
  const wants = frameFor(
    focus,
    pair,
    { width, height, ...covered },
    FOV,
    alone ? GUARD_VIEW : undefined,
  );
  const view = useRef(wants);

  useEffect(() => {
    control.current.invalidate = () => invalidate();
    invalidate();
  }, [control, invalidate, focus, legs, width, height]);

  useFrame((_, delta) => {
    if (elapsed.current < INTRO_MS) {
      // Real time, so a slow phone drops frames instead of dragging. The first
      // frame's delta is the time spent loading, so it does not count.
      if (started.current) elapsed.current += delta * 1000;
      started.current = true;
      entrance.current = introAt(elapsed.current);
      invalidate();
    }
    const c = control.current;
    const next =
      still && c.orbit.target ? { ...c.orbit, ...c.orbit.target, target: null } : c.orbit;
    const stepped = stepOrbit(next, delta);
    if (stepped !== c.orbit) {
      c.orbit = stepped;
      invalidate();
    }
    const v = view.current;
    view.current = still
      ? wants
      : {
          x: glide(v.x, wants.x, delta),
          y: glide(v.y, wants.y, delta),
          distance: glide(v.distance, wants.distance, delta),
        };
    const { x, y, distance } = view.current;
    if (x !== wants.x || y !== wants.y || distance !== wants.distance) invalidate();

    // Everything turns about what is being looked at, so a pair keeps its
    // distance and the feet can never cross.
    const { yaw, pitch, zoom } = c.orbit;
    turntable.current?.rotation.set(0, yaw + entrance.current.yaw, 0);
    middle.current?.position.set(-x, 0, 0);
    const d = distance / zoom;
    camera.position.set(0, y + d * Math.sin(pitch), d * Math.cos(pitch));
    camera.lookAt(0, y, 0);
  });

  return (
    <>
      {!alone && <Glow color={colors.neutral[700]} peak={0.55} size={[1.1, 0.9]} lift={-0.002} />}
      <group ref={turntable}>
        <group ref={middle}>
          {shown.map(({ side, fit }) => (
            <group key={side} position={[pair ? legSpread(side) : 0, 0, 0]}>
              <Leg {...{ side, fit, scale, focus, design, paint, entrance, still, alone }} />
            </group>
          ))}
        </group>
      </group>
    </>
  );
}

const TAP_PX = 8;
const DOUBLE_TAP_MS = 300;

function fingersApart(event: GestureResponderEvent): number | null {
  const [a, b] = event.nativeEvent.touches ?? [];
  return a && b ? Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY) : null;
}

export default function LegViewerScene(props: SceneProps) {
  const { control, still, onTurned } = props;
  const turned = useRef(onTurned);
  turned.current = onTurned;

  const responder = useMemo(() => {
    let last = { dx: 0, dy: 0 };
    let apart: number | null = null;
    let owned = false;
    let lastTap = 0;
    const set = (orbit: Orbit) => {
      control.current.orbit = orbit;
      control.current.invalidate();
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      // Every drag and pinch here is ours; the page does not scroll under them.
      onMoveShouldSetPanResponderCapture: (event, g) =>
        fingersApart(event) !== null || isDrag(g.dx, g.dy),
      onPanResponderTerminationRequest: () => !owned,
      onPanResponderGrant: (_, g) => {
        last = { dx: g.dx, dy: g.dy };
        apart = null;
        owned = false;
        set({ ...control.current.orbit, spin: 0, target: null });
      },
      onPanResponderMove: (event, g) => {
        const now = fingersApart(event);
        if (now !== null) {
          owned = true;
          if (apart !== null) set(pinched(control.current.orbit, now / apart));
        } else if (owned || isDrag(g.dx, g.dy)) {
          // A finger lifted after a pinch must not jump the legs round.
          if (owned && apart === null) {
            set(dragged(control.current.orbit, g.dx - last.dx, g.dy - last.dy));
          }
          owned = true;
          turned.current?.();
        }
        apart = now;
        last = { dx: g.dx, dy: g.dy };
      },
      onPanResponderRelease: (event, g) => {
        if (owned) {
          if (!still && apart === null) set(flicked(control.current.orbit, g.vx * 1000));
          return;
        }
        if (Math.hypot(g.dx, g.dy) > TAP_PX) return;
        const at = event.nativeEvent.timestamp;
        if (at - lastTap < DOUBLE_TAP_MS) set(sentHome(control.current.orbit));
        lastTap = at;
      },
    });
  }, [control, still]);

  return (
    <View style={styles.fill} {...responder.panHandlers}>
      <Canvas flat frameloop="demand" camera={{ position: [0, 0, 3], fov: FOV }}>
        <color attach="background" args={[props.alone ? colors.stageGuard : colors.surfaceDark]} />
        {/* White lights only, so a picked color looks like itself. */}
        <hemisphereLight args={['#ffffff', colors.neutral[700], 1.1]} />
        <directionalLight position={[-2.2, 1.7, 2.4]} intensity={2.3} />
        <directionalLight position={[2.4, 1.2, -1.6]} intensity={2} />
        <Legs3D {...props} />
      </Canvas>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
