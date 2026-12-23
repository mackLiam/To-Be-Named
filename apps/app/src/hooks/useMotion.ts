import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform } from 'react-native';

// react-native-web has no native driver and warns when asked for one.
const useNativeDriver = Platform.OS !== 'web';

/** Null until the system setting has been read, so nothing moves before it is known. */
export function useReducedMotion(): boolean | null {
  const [reduced, setReduced] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => live && setReduced(value))
      .catch(() => live && setReduced(true));
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  return reduced;
}

export function usePressScale() {
  const scale = useRef(new Animated.Value(1)).current;
  const [pressed, setPressed] = useState(false);
  const to = (toValue: number, duration: number) =>
    Animated.timing(scale, { toValue, duration, useNativeDriver }).start();
  return {
    scale,
    pressed,
    onPressIn: () => {
      setPressed(true);
      to(0.98, 90);
    },
    onPressOut: () => {
      setPressed(false);
      to(1, 120);
    },
  };
}

/** Slides in from the right once, on first mount. */
export function useSlideIn(distance: number) {
  const reduced = useReducedMotion();
  const x = useRef(new Animated.Value(distance)).current;
  useEffect(() => {
    if (reduced === null) return;
    if (reduced) {
      x.setValue(0);
      return;
    }
    Animated.timing(x, {
      toValue: 0,
      duration: 220,
      easing: Easing.out(Easing.cubic),
      useNativeDriver,
    }).start();
  }, [reduced, x]);
  return x;
}
