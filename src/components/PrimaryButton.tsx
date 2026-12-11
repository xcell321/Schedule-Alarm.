import { Pressable, Text } from 'react-native';
import { colors, radius } from '../theme';

type Variant = 'primary' | 'secondary' | 'dangerOutline';

type Props = {
  title: string;
  onPress: () => void;
  variant?: Variant;
  disabled?: boolean;
};

/** Big touch target (56px) — navy primary, white secondary, red-outline danger. */
export default function PrimaryButton({ title, onPress, variant = 'primary', disabled }: Props) {
  const bg =
    variant === 'primary' ? colors.navy : variant === 'secondary' ? colors.white : colors.white;
  // W21: a disabled primary is dark ink text on the grey pill (14.42:1),
  // never white on grey (1.24:1) — and never dimmed by opacity.
  const textColor = disabled
    ? colors.ink
    : variant === 'dangerOutline'
      ? colors.danger
      : variant === 'primary'
        ? colors.white
        : colors.ink;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={({ pressed }) => ({
        height: 56,
        borderRadius: radius.md,
        backgroundColor: disabled ? colors.line : bg,
        borderWidth: variant === 'primary' ? 0 : 1,
        // W43: dangerOutline gets a red border, visibly distinct from
        // secondary's grey border.
        borderColor: variant === 'dangerOutline' ? colors.danger : colors.line,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 16,
        opacity: disabled ? 1 : pressed ? 0.8 : 1,
      })}
    >
      <Text style={{ fontSize: 16, fontWeight: '600', color: textColor }}>{title}</Text>
    </Pressable>
  );
}
