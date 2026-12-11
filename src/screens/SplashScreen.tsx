import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Pressable, SafeAreaView, Text, View } from 'react-native';
import Logo from '../components/Logo';
import { colors } from '../theme';

type Props = { onDone: () => void };

/** Entrance inside the motion tokens: 300ms, explicit easing, with a
 * 200ms exit fade instead of a hard cut (S48). With reduced motion
 * on (W44) there is no entrance animation and no auto-advance — the
 * user taps to continue. */
const ENTRANCE_MS = 300;
const EXIT_MS = 200;
const AUTO_ADVANCE_MS = 2000;

export default function SplashScreen({ onDone }: Props) {
  const opacity = useRef(new Animated.Value(0)).current;
  const scale = useRef(new Animated.Value(0.9)).current;
  const doneRef = useRef(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const reduceMotionRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => {
        if (cancelled) return;
        reduceMotionRef.current = value;
        setReduceMotion(value);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const finish = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    if (reduceMotionRef.current) {
      onDone();
      return;
    }
    Animated.timing(opacity, { toValue: 0, duration: EXIT_MS, useNativeDriver: true }).start(
      () => onDone(),
    );
  };

  useEffect(() => {
    if (reduceMotion) {
      // W44: no animation, no auto-advance — show the final state and wait for a tap.
      opacity.setValue(1);
      scale.setValue(1);
      return;
    }
    Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration: ENTRANCE_MS,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
      Animated.timing(scale, {
        toValue: 1,
        duration: ENTRANCE_MS,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
    ]).start();
    const timer = setTimeout(finish, AUTO_ADVANCE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduceMotion]);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.navy }}>
      <Pressable onPress={finish} style={{ flex: 1, backgroundColor: colors.navy }} accessibilityLabel="Continue to Home" accessibilityRole="button">
      <Animated.View
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          opacity,
          transform: [{ scale }],
        }}
      >
        <Logo size={120} />
        <Text style={{ fontSize: 32, fontWeight: '700', color: colors.white, marginTop: 28 }}>
          Schedule Alarm
        </Text>
        <Text style={{ fontSize: 15, color: colors.white, opacity: 0.85, marginTop: 10 }}>
          Never miss a class or appointment.
        </Text>
        <View style={{ width: 48, height: 4, borderRadius: 2, backgroundColor: colors.amber, marginTop: 24 }} />
        <Text style={{ fontSize: 13, color: colors.white, opacity: 0.7, marginTop: 120 }}>
          Tap anywhere to continue
        </Text>
        {!reduceMotion && (
          <Text style={{ fontSize: 13, fontWeight: '600', color: colors.amber, marginTop: 8 }}>
            Auto-advances to Home in 2s
          </Text>
        )}
      </Animated.View>
      </Pressable>
    </SafeAreaView>
  );
}
