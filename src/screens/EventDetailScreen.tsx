import { useState } from 'react';
import { Alert, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import type { AlarmSetting, ScheduleEvent } from '../lib/types';
import { alarmLabel, RINGTONES } from '../lib/types';
import { validateEventInput } from '../lib/validateEvent';
import { toLocalIsoDate } from '../lib/dates';
import { formatDateLong, formatTime12h } from '../lib/parseSchedule';
import { clockLinkFor, openClockLink } from '../lib/clockLink';
import PrimaryButton from '../components/PrimaryButton';
import Toggle from '../components/Toggle';
import { colors, radius, repeatLabel, shadow, spacing, subtractMinutes, WEEKDAYS_SHORT } from '../theme';

type Props = {
  event: ScheduleEvent;
  onBack: () => void;
  onUpdate: (event: ScheduleEvent) => Promise<boolean>;
  onDelete: (event: ScheduleEvent) => void;
  onOpenSettings: (event: ScheduleEvent) => void;
  onToggleAlarm: (event: ScheduleEvent, alarm: AlarmSetting, next: boolean) => Promise<void>;
};

export default function EventDetailScreen({ event, onBack, onUpdate, onDelete, onOpenSettings, onToggleAlarm }: Props) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(event.title);
  const [date, setDate] = useState(event.date);
  const [startTime, setStartTime] = useState(event.startTime);
  const [endTime, setEndTime] = useState(event.endTime);
  const [location, setLocation] = useState(event.location);
  const [repeatDays, setRepeatDays] = useState<number[]>(event.repeatWeekdays);

  const firstAlarm = event.alarms.find((a) => a.enabled) ?? event.alarms[0];
  const ringtoneName =
    RINGTONES.find((r) => r.id === firstAlarm?.ringtoneId)?.name ?? 'Morning Bell';

  const saveEdit = async () => {
    const errors = validateEventInput({ title, date, startTime, endTime });
    if (errors.length > 0) {
      Alert.alert('Check the event', errors[0]);
      return;
    }
    const ok = await onUpdate({ ...event, title: title.trim(), date, startTime, endTime, location: location.trim(), repeatWeekdays: repeatDays });
    if (ok) setEditing(false);
  };

  const confirmDelete = () => {
    Alert.alert('Delete this event?', `"${event.title}" and its alarms will be removed.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => onDelete(event) },
    ]);
  };

  const toggleRepeat = (day: number) =>
    setRepeatDays((prev) => (prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort()));

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 32 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Pressable onPress={onBack} hitSlop={12} style={{ paddingRight: 12 }}>
              <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>{'< '}</Text>
            </Pressable>
            <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>Event</Text>
          </View>
          <Pressable onPress={() => setEditing((e) => !e)} hitSlop={12}>
            <Text style={{ fontSize: 14, fontWeight: '600', color: colors.navy }}>{editing ? 'Cancel' : 'Edit'}</Text>
          </Pressable>
        </View>

        {/* event card */}
        <View
          style={{
            backgroundColor: colors.card,
            borderRadius: radius.lg,
            borderWidth: 1,
            borderColor: colors.border,
            padding: 20,
            marginTop: 16,
            ...shadow,
          }}
        >
          {editing ? (
            <>
              <Text style={label}>TITLE</Text>
              <TextInput value={title} onChangeText={setTitle} style={field} />
              <View style={{ flexDirection: 'row', marginTop: 12 }}>
                <View style={{ flex: 1, marginRight: 8 }}>
                  <Text style={label}>DATE</Text>
                  <TextInput value={date} onChangeText={setDate} placeholder={toLocalIsoDate(new Date())} keyboardType="numbers-and-punctuation" style={field} />
                </View>
                <View style={{ flex: 1, marginRight: 8 }}>
                  <Text style={label}>START</Text>
                  <TextInput value={startTime} onChangeText={setStartTime} placeholder="08:00" keyboardType="numbers-and-punctuation" style={field} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={label}>END</Text>
                  <TextInput value={endTime} onChangeText={setEndTime} placeholder="10:00" keyboardType="numbers-and-punctuation" style={field} />
                </View>
              </View>
              <Text style={[label, { marginTop: 12 }]}>LOCATION</Text>
              <TextInput value={location} onChangeText={setLocation} placeholder="Room 204" style={field} />
            </>
          ) : (
            <>
              <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>{event.title}</Text>
              <Text style={{ fontSize: 14, color: colors.muted, marginTop: 6 }}>{formatDateLong(event.date)}</Text>
              <Text style={{ fontSize: 16, fontWeight: '600', color: colors.navy, marginTop: 6 }}>
                {formatTime12h(event.startTime)} – {formatTime12h(event.endTime)}
              </Text>
              {event.location ? (
                <Text style={{ fontSize: 13, color: colors.muted, marginTop: 6 }}>{event.location}</Text>
              ) : null}
            </>
          )}
        </View>

        {/* repeats */}
        <View
          style={{
            backgroundColor: colors.card,
            borderRadius: radius.lg,
            borderWidth: 1,
            borderColor: colors.border,
            padding: 16,
            marginTop: 16,
            ...shadow,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <View>
              <Text style={{ fontSize: 15, fontWeight: '600', color: colors.ink }}>Repeats</Text>
              <Text style={{ fontSize: 13, color: colors.muted, marginTop: 2 }}>
                {editing ? 'Tap the days it repeats' : repeatLabel(event.repeatWeekdays)}
              </Text>
            </View>
            {!editing && (
              <Toggle
                value={event.repeatWeekdays.length > 0}
                onChange={(on) => onUpdate({ ...event, repeatWeekdays: on ? [1, 3] : [] })}
                label="Repeat this event"
              />
            )}
          </View>
          {editing && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 12 }}>
              {WEEKDAYS_SHORT.map((name, day) => {
                const on = repeatDays.includes(day);
                return (
                  <Pressable
                    key={name}
                    onPress={() => toggleRepeat(day)}
                    style={{
                      minWidth: 48,
                      height: 48,
                      borderRadius: 24,
                      backgroundColor: on ? colors.navy : colors.white,
                      borderWidth: 1,
                      borderColor: on ? colors.navy : colors.line,
                      alignItems: 'center',
                      justifyContent: 'center',
                      paddingHorizontal: 10,
                      marginRight: 8,
                      marginBottom: 8,
                    }}
                  >
                    <Text style={{ fontSize: 13, fontWeight: '600', color: on ? colors.white : colors.ink }}>
                      {name}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>

        {editing && (
          <View style={{ marginTop: 16 }}>
            <PrimaryButton title="Save changes" onPress={saveEdit} />
          </View>
        )}

        {/* alarms */}
        <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink, marginTop: 20, marginBottom: 12 }}>
          Alarms
        </Text>
        {event.alarms.map((alarm, i) => {
          const alarmTime = subtractMinutes(event.startTime, alarm.offsetMinutes);
          const clock = clockLinkFor(event, alarm);
          return (
            <View
              key={alarm.id}
              style={{
                backgroundColor: colors.card,
                borderRadius: radius.lg,
                borderWidth: 1,
                borderColor: colors.border,
                padding: 16,
                marginBottom: 12,
                ...shadow,
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 15, fontWeight: '600', color: colors.ink }}>
                    Alarm {i + 1} — {formatTime12h(alarmTime)}
                  </Text>
                  <Text style={{ fontSize: 13, color: colors.muted, marginTop: 2 }}>
                    {alarmLabel(alarm.offsetMinutes)}
                  </Text>
                </View>
                <Toggle
                  value={alarm.enabled}
                  onChange={(next) => void onToggleAlarm(event, alarm, next)}
                  label={`Alarm ${i + 1} for ${event.title}`}
                />
              </View>
              {clock.available && (
                <Pressable
                  onPress={() => openClockLink(event, alarm)}
                  style={{
                    marginTop: 12,
                    height: 48,
                    borderRadius: radius.md,
                    borderWidth: 1,
                    borderColor: colors.navy,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Text style={{ fontSize: 14, fontWeight: '600', color: colors.navy }}>
                    + {clock.label} (Android backup)
                  </Text>
                </Pressable>
              )}
            </View>
          );
        })}
        {event.alarms.length === 0 && (
          <Text style={{ fontSize: 14, color: colors.muted }}>No alarms yet — open Alarm settings to add one.</Text>
        )}

        {/* ringtone */}
        <Pressable
          onPress={() => onOpenSettings(event)}
          style={{
            backgroundColor: colors.card,
            borderRadius: radius.lg,
            borderWidth: 1,
            borderColor: colors.border,
            padding: 16,
            marginTop: 4,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            ...shadow,
          }}
        >
          <View>
            <Text style={{ fontSize: 15, fontWeight: '600', color: colors.ink }}>Ringtone</Text>
            <Text style={{ fontSize: 13, color: colors.muted, marginTop: 2 }}>{ringtoneName}</Text>
          </View>
          <Text style={{ fontSize: 14, fontWeight: '600', color: colors.navy }}>Change ›</Text>
        </Pressable>

        {/* edit / delete */}
        <View style={{ flexDirection: 'row', marginTop: 20 }}>
          <View style={{ flex: 1, marginRight: 8 }}>
            <PrimaryButton title="Edit event" onPress={() => setEditing(true)} />
          </View>
          <View style={{ flex: 1, marginLeft: 8 }}>
            <PrimaryButton title="Delete" variant="dangerOutline" onPress={confirmDelete} />
          </View>
        </View>
        <Text style={{ fontSize: 12, color: colors.muted, textAlign: 'center', marginTop: 16 }}>
          Changes update the alarm automatically.
        </Text>
      </ScrollView>
    </View>
  );
}

const label = { fontSize: 12, fontWeight: '600', color: colors.muted } as const;

const field = {
  backgroundColor: colors.bg,
  borderRadius: radius.sm,
  borderWidth: 1,
  borderColor: colors.border,
  paddingHorizontal: 12,
  paddingVertical: 10,
  fontSize: 15,
  color: colors.ink,
  marginTop: 4,
} as const;
