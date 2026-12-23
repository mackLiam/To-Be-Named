import { createContext, useContext, useEffect, useMemo } from 'react';

/** Set by Screen: true stops the page from scrolling. */
export const ScrollLockContext = createContext<(locked: boolean) => void>(() => {});

/** Spread on a view whose drags are its own, so the page never moves under them. */
export function useScrollLock() {
  const lock = useContext(ScrollLockContext);
  // Gone mid-touch, no touch end would ever arrive.
  useEffect(() => () => lock(false), [lock]);
  return useMemo(
    () => ({
      onTouchStart: () => lock(true),
      onTouchEnd: (event: { nativeEvent: { touches: ArrayLike<unknown> } }) =>
        lock(event.nativeEvent.touches.length > 0),
      onTouchCancel: () => lock(false),
    }),
    [lock],
  );
}
