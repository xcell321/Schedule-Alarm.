import { Pressable, Text, View } from 'react-native';
import type { AlarmSetting, ScheduleEvent } from '../lib/types';
import { formatTime12h } from '../lib/parseSchedule';
import { eventAlarmChip, ringTimeDisplay } from '../lib/alarmTimes';
import { colors, offsetShort, radius, shadow } from '../theme';

type Props = {
  event: ScheduleEvent;
  accent?: 'navy' | 'amber';
  onPress: () => void;
};

/**
 * Event card exactly like Figma Home: coloured side bar, title,
 * "8:00 – 10:00 AM · Room 204", light-blue alarm chip
 * "Alarm 6:00 AM · 2h before". Data comes from the event — nothing hardcoded.
 */
export default function EventCard({ event, accent = 'navy', onPress }: Props) {
  const chip = eventAlarmChip(event);

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => ({
        backgroundColor: colors.card,
        borderRadius: radius.lg,
        borderWidth: 1,
        borderColor: colors.border,
        padding: 16,
        paddingLeft: 22,
        marginBottom: 12,
        opacity: pressed ? 0.85 : 1,
        ...shadow,
      })}
    >
      {/* side accent bar */}
      <View
        style={{
          position: 'absolute',
          left: 12,
          top: 16,
          bottom: 16,
          width: 6,
          borderRadius: 3,
          backgroundColor: accent === 'navy' ? colors.navy : colors.amber,
        }}
      />
      <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }} numberOfLines={1} maxFontSizeMultiplier={1.5}>{event.title}</Text>
      <Text style={{ fontSize: 13, color: colors.muted, marginTop: 4 }}>
        {formatTime12h(event.startTime)} – {formatTime12h(event.endTime)}
        {event.location ? ` · ${event.location}` : ''}
      </Text>
      {chip.kind === 'future' ? (
        <View
          style={{
            alignSelf: 'flex-start',
            backgroundColor: colors.chipBg,
            borderRadius: 13,
            paddingHorizontal: 12,
            paddingVertical: 6,
            marginTop: 10,
          }}
        >
          <Text style={{ fontSize: 13, fontWeight: '600', color: colors.navy }}>
            Alarm {ringTimeDisplay(chip.at, chip.alarm.offsetMinutes)} · {offsetShort(chip.alarm.offsetMinutes)} before
          </Text>
        </View>
      ) : (
        <View
          style={{
            alignSelf: 'flex-start',
            backgroundColor: colors.chipBg,
            borderRadius: 13,
            paddingHorizontal: 12,
            paddingVertical: 6,
            marginTop: 10,
          }}
        >
          {/* W6: a past event whose alarms are still ON is expired — never "No alarm set". */}
          <Text style={{ fontSize: 13, fontWeight: '600', color: colors.mutedDark }}>
            {chip.kind === 'passed' ? 'Alarm passed' : 'No alarm set'}
          </Text>
        </View>
      )}
    </Pressable>
  );
}
