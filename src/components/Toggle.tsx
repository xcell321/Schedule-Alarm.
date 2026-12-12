import { useEffect, useRef } from 'react';
import { Animated, Pressable } from 'react-native';
import { colors } from '../theme';
import { useReduceMotion } from '../lib/reducedMotion';

type Props = {
  value: boolean;
  onChange: (next: boolean) => void;
  label?: string;
  /** While true the switch cannot be tapped (a reschedule is in flight). */
  disabled?: boolean;
};

/** 48x28 switch — navy when on, mid-grey when off (the track meets the
 * 3:1 non-text minimum, R6 W13). The knob slides on an Animated value
 * (S18), never an instant alignSelf jump. */
export default function Toggle({ value, onChange, label, disabled = false }: Props) {
  const translateX = useRef(new Animated.Value(value ? 20 : 0)).current;
  const reduceMotion = useReduceMotion();

  useEffect(() => {
    if (reduceMotion) {
      // R8 W8: instant — the knob sits at its end position, no slide.
      translateX.setValue(value ? 20 : 0);
      return;
    }
    Animated.timing(translateX, {
      toValue: value ? 20 : 0,
      duration: 150,
      useNativeDriver: true,
    }).start();
  }, [value, reduceMotion, translateX]);

  return (
    <Pressable
      onPress={() => onChange(!value)}
      disabled={disabled}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled }}
      accessibilityLabel={label}
      hitSlop={8}
      style={({ pressed }) => ({
        width: 48,
        height: 28,
        borderRadius: 14,
        backgroundColor: value ? colors.navy : colors.toggleOff,
        justifyContent: 'center',
        paddingHorizontal: 3,
        opacity: disabled ? 0.5 : pressed ? 0.75 : 1,
      })}
    >
      <Animated.View
        style={{
          width: 22,
          height: 22,
          borderRadius: 11,
          backgroundColor: colors.white,
          transform: [{ translateX }],
        }}
      />
    </Pressable>
  );
}
