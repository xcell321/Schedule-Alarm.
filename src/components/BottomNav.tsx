import { Pressable, Text, View } from 'react-native';
import { colors } from '../theme';

export type NavTab = 'home' | 'calendar' | 'more';

type Props = {
  active: NavTab;
  onNavigate: (tab: NavTab) => void;
  onAdd: () => void;
};

/**
 * Bottom nav (Figma): Home | Calendar | (+) | More.
 * The big 64px navy circular + button in the centre is the one Upload
 * entry — there is no separate Upload label anymore (W41). Each item
 * has an icon plus a label, a 44pt target, and exposes its selected
 * state to screen readers (S57).
 */
export default function BottomNav({ active, onNavigate, onAdd }: Props) {
  const item = (tab: NavTab, label: string, icon: string) => {
    const isActive = active === tab;
    return (
      <Pressable
        onPress={() => onNavigate(tab)}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: isActive }}
        style={({ pressed }) => ({
          flex: 1,
          minHeight: 44,
          alignItems: 'center',
          justifyContent: 'center',
          paddingVertical: 6,
          opacity: pressed ? 0.7 : 1,
        })}
      >
        <Text
          style={{
            fontSize: 18,
            color: isActive ? colors.navy : colors.muted,
          }}
          maxFontSizeMultiplier={1.5}
        >
          {icon}
        </Text>
        <Text
          style={{
            fontSize: 13,
            fontWeight: isActive ? '600' : '500',
            color: isActive ? colors.navy : colors.muted,
          }}
          maxFontSizeMultiplier={1.5}
        >
          {label}
        </Text>
      </Pressable>
    );
  };

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: colors.white,
        borderTopWidth: 1,
        borderTopColor: colors.line,
        paddingBottom: 8,
      }}
    >
      {item('home', 'Home', '⌂')}
      {item('calendar', 'Calendar', '▦')}
      {/* centre + button */}
      <View style={{ width: 76, alignItems: 'center' }}>
        <Pressable
          onPress={onAdd}
          accessibilityRole="button"
          accessibilityLabel="Add schedule"
          style={({ pressed }) => ({
            width: 64,
            height: 64,
            borderRadius: 32,
            backgroundColor: colors.navy,
            alignItems: 'center',
            justifyContent: 'center',
            marginTop: 0,
            shadowColor: colors.ink,
            shadowOffset: { width: 0, height: 4 },
            shadowOpacity: 0.2,
            shadowRadius: 10,
            elevation: 5,
            opacity: pressed ? 0.8 : 1,
          })}
        >
          <Text style={{ fontSize: 30, fontWeight: '700', color: colors.white, lineHeight: 34 }}>+</Text>
        </Pressable>
      </View>
      {item('more', 'More', '•••')}
    </View>
  );
}
