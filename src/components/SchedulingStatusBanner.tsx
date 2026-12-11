// Scheduling-status banner (R5-C5/S25/S33): one banner, one copy
// source (`schedulingOutcomeCopy`), shown on every screen — Home,
// Detail, Upload, and Settings — so the scheduling status is never
// Home-only and Detail stays a visible retry path. Renders nothing
// when the outcome is ok or unknown.
import { Pressable, Text, View } from 'react-native';
import * as Linking from 'expo-linking';
import { schedulingOutcomeCopy, type ScheduleOutcome } from '../lib/notifications';
import { colors } from '../theme';

const box = {
  backgroundColor: colors.amberSoft,
  borderRadius: 18,
  paddingVertical: 10,
  paddingHorizontal: 16,
  alignItems: 'center',
  marginBottom: 12,
} as const;

export default function SchedulingStatusBanner({ outcome }: { outcome: ScheduleOutcome | null }) {
  const copy = outcome ? schedulingOutcomeCopy(outcome) : null;
  if (!copy) return null;
  // W49: a denied permission cannot be re-asked in-app — iOS/Android
  // ignore repeat permission requests — so the denied banner itself is
  // the way back to Settings. Other outcomes stay plain text.
  if (outcome?.status === 'denied') {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open Settings to allow notifications"
        onPress={() => void Linking.openSettings()}
        style={({ pressed }) => ({ ...box, opacity: pressed ? 0.85 : 1 })}
      >
        <Text style={{ fontSize: 13, color: colors.navy, textAlign: 'center' }}>{copy.message}</Text>
        <Text style={{ fontSize: 13, fontWeight: '700', color: colors.navy, textAlign: 'center', marginTop: 4 }}>
          Open Settings
        </Text>
      </Pressable>
    );
  }
  return (
    <View accessibilityRole="alert" style={box}>
      <Text style={{ fontSize: 13, color: colors.navy, textAlign: 'center' }}>{copy.message}</Text>
    </View>
  );
}
