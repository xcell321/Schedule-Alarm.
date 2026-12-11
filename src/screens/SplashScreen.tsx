import { useEffect, useRef } from 'react';
import { Animated, Pressable, Text, View } from 'react-native';
import Logo from '../components/Logo';
import { colors } from '../theme';

type Props = { onDone: () => void };

/** Full navy intro — logo fades + scales in, tap anywhere or 2s timer continues. */
export default function SplashScreen({ onDone }: Props) {
  const opacity = useRef(new Animated.Value(0)).current;
  const scale = useRef(new Animated.Value(0.9)).current;
  const doneRef = useRef(false);

  const finish = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    onDone();
  };

  useEffect(() => {
    Animated.parallel([
      Animated.timing(opacity, { toValue: 1, duration: 600, useNativeDriver: true }),
      Animated.timing(scale, { toValue: 1, duration: 600, useNativeDriver: true }),
    ]).start();
    const timer = setTimeout(finish, 2000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Pressable onPress={finish} style={{ flex: 1, backgroundColor: colors.navy }}>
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
        <Text style={{ fontSize: 13, fontWeight: '600', color: colors.amber, marginTop: 8 }}>
          Auto-advances to Home in 2s
        </Text>
      </Animated.View>
    </Pressable>
  );
}
