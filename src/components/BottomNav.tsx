import { Pressable, Text, View } from 'react-native';
import { colors } from '../theme';

export type NavTab = 'home' | 'calendar' | 'more';

type Props = {
  active: NavTab;
  onNavigate: (tab: NavTab) => void;
  onAdd: () => void;
};

/**
 * Bottom nav (Figma): Home | Calendar | (+) | Upload | More.
 * The big 64px navy circular + button in the centre opens Upload,
 * and so does the Upload label.
 */
export default function BottomNav({ active, onNavigate, onAdd }: Props) {
  const item = (tab: NavTab | 'upload', label: string) => {
    const isActive = active === tab;
    return (
      <Pressable
        onPress={() => (tab === 'upload' ? onAdd() : onNavigate(tab))}
        accessibilityRole="button"
        style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 10 }}
      >
        <Text
          style={{
            fontSize: 11,
            fontWeight: isActive ? '600' : '500',
            color: isActive ? colors.navy : colors.muted,
          }}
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
      {item('home', 'Home')}
      {item('calendar', 'Calendar')}
      {/* centre + button */}
      <View style={{ width: 76, alignItems: 'center' }}>
        <Pressable
          onPress={onAdd}
          accessibilityRole="button"
          accessibilityLabel="Add schedule"
          style={{
            width: 64,
            height: 64,
            borderRadius: 32,
            backgroundColor: colors.navy,
            alignItems: 'center',
            justifyContent: 'center',
            marginTop: -28,
            shadowColor: colors.ink,
            shadowOffset: { width: 0, height: 4 },
            shadowOpacity: 0.2,
            shadowRadius: 10,
            elevation: 5,
          }}
        >
          <Text style={{ fontSize: 30, fontWeight: '700', color: colors.white, lineHeight: 34 }}>+</Text>
        </Pressable>
      </View>
      {item('upload', 'Upload')}
      {item('more', 'More')}
    </View>
  );
}
