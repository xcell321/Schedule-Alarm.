import { Pressable, View } from 'react-native';
import { colors } from '../theme';

type Props = {
  value: boolean;
  onChange: (next: boolean) => void;
  label?: string;
};

/** 48x28 switch — navy when on, light grey when off (Figma toggle). */
export default function Toggle({ value, onChange, label }: Props) {
  return (
    <Pressable
      onPress={() => onChange(!value)}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      accessibilityLabel={label}
      hitSlop={8}
      style={{
        width: 48,
        height: 28,
        borderRadius: 14,
        backgroundColor: value ? colors.navy : colors.toggleOff,
        justifyContent: 'center',
        paddingHorizontal: 3,
      }}
    >
      <View
        style={{
          width: 22,
          height: 22,
          borderRadius: 11,
          backgroundColor: colors.white,
          alignSelf: value ? 'flex-end' : 'flex-start',
        }}
      />
    </Pressable>
  );
}
