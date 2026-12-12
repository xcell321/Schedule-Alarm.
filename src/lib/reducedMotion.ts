import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

/**
 * R8 W8: one shared reduced-motion query, following the Splash pattern
 * exactly (SplashScreen.tsx): one `isReduceMotionEnabled()` read on
 * mount, cancelled-flag guard, failures swallowed. Callers render the
 * final state immediately when true instead of animating.
 */
export function useReduceMotion(): boolean {
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    let cancelled = false;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => {
        if (cancelled) return;
        setReduceMotion(value);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  return reduceMotion;
}
