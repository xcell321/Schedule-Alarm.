import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { Animated, View } from 'react-native';
import { useReduceMotion } from '../lib/reducedMotion';

type Props = {
  screenKey: string;
  children: ReactNode;
};

/**
 * R7-W18 (D8): one fade + small slide for screen changes, built-in
 * `Animated` only — no new dependency. Re-runs its entrance animation
 * whenever `screenKey` changes (the screen name from App). 250 ms,
 * `useNativeDriver: true`; no width/height animation.
 */
export default function ScreenTransition({ screenKey, children }: Props) {
  const opacity = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(8)).current;
  const reduceMotion = useReduceMotion();

  useEffect(() => {
    if (reduceMotion) {
      // R8 W8: instant cut — final values, no Animated.timing run.
      opacity.setValue(1);
      translateY.setValue(0);
      return;
    }
    opacity.setValue(0);
    translateY.setValue(8);
    Animated.parallel([
      Animated.timing(opacity, { toValue: 1, duration: 250, useNativeDriver: true }),
      Animated.timing(translateY, { toValue: 0, duration: 250, useNativeDriver: true }),
    ]).start();
  }, [screenKey, reduceMotion, opacity, translateY]);

  if (reduceMotion) {
    return <View style={{ flex: 1 }}>{children}</View>;
  }
  return (
    <Animated.View style={{ flex: 1, opacity, transform: [{ translateY }] }}>{children}</Animated.View>
  );
}
