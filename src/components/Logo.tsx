import { View } from 'react-native';
import { colors } from '../theme';

type Props = { size?: number };

/**
 * Alarm-clock mark drawn with Views only (no image asset).
 * Amber disc, white face with navy ring, navy bells + knob, navy hands
 * (hour ~10 o'clock, minute ~2 o'clock), amber centre dot.
 * Matches the Figma "Logo / Alarm mark" component.
 */
export default function Logo({ size = 120 }: Props) {
  const face = Math.round(size * 0.77);
  const ringW = Math.max(2, Math.round(size * 0.04));
  const handW = Math.max(2, Math.round(size * 0.05));
  const bellW = Math.round(size * 0.25);
  const bellH = Math.max(4, Math.round(size * 0.12));
  const knobW = Math.max(4, Math.round(size * 0.12));
  const knobH = Math.max(4, Math.round(size * 0.1));
  const dot = Math.max(4, Math.round(size * 0.1));

  const hourLen = Math.round(size * 0.25);
  const minLen = Math.round(size * 0.3);

  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: colors.amber,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {/* bells */}
      <View
        style={{
          position: 'absolute',
          top: size * 0.01,
          left: size * 0.12,
          width: bellW,
          height: bellH,
          borderRadius: bellH / 2,
          backgroundColor: colors.navy,
          transform: [{ rotate: '-32deg' }],
        }}
      />
      <View
        style={{
          position: 'absolute',
          top: size * 0.01,
          right: size * 0.12,
          width: bellW,
          height: bellH,
          borderRadius: bellH / 2,
          backgroundColor: colors.navy,
          transform: [{ rotate: '32deg' }],
        }}
      />
      {/* top knob */}
      <View
        style={{
          position: 'absolute',
          top: -size * 0.015,
          width: knobW,
          height: knobH,
          borderRadius: knobH / 2,
          backgroundColor: colors.navy,
        }}
      />
      {/* face */}
      <View
        style={{
          width: face,
          height: face,
          borderRadius: face / 2,
          backgroundColor: colors.white,
          borderWidth: ringW,
          borderColor: colors.navy,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      />
      {/* hour hand (~10 o'clock) — wrapper pivots around the clock centre */}
      <View
        style={{
          position: 'absolute',
          width: size,
          height: size,
          alignItems: 'center',
          transform: [{ rotate: '-30deg' }],
        }}
      >
        <View
          style={{
            width: handW,
            height: hourLen,
            borderRadius: handW / 2,
            backgroundColor: colors.navy,
            marginTop: size / 2 - hourLen + handW,
          }}
        />
      </View>
      {/* minute hand (~2 o'clock) */}
      <View
        style={{
          position: 'absolute',
          width: size,
          height: size,
          alignItems: 'center',
          transform: [{ rotate: '60deg' }],
        }}
      >
        <View
          style={{
            width: Math.max(2, handW - 1),
            height: minLen,
            borderRadius: handW / 2,
            backgroundColor: colors.navy,
            marginTop: size / 2 - minLen + handW,
          }}
        />
      </View>
      {/* centre dot */}
      <View
        style={{
          position: 'absolute',
          width: dot,
          height: dot,
          borderRadius: dot / 2,
          backgroundColor: colors.amber,
        }}
      />
    </View>
  );
}
