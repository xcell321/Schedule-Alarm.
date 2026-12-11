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
  const textColor = variant === 'dangerOutline' ? colors.danger : variant === 'primary' ? colors.white : colors.ink;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={{
        height: 56,
        borderRadius: radius.md,
        backgroundColor: disabled ? colors.line : bg,
        borderWidth: variant === 'primary' ? 0 : 1,
        borderColor: variant === 'dangerOutline' ? colors.line : colors.line,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 16,
        opacity: disabled ? 0.6 : 1,
      }}
    >
      <Text style={{ fontSize: 16, fontWeight: '600', color: textColor }}>{title}</Text>
    </Pressable>
  );
}
