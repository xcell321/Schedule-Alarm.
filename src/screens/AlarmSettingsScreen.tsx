import { useState } from 'react';
import { Alert, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import type { AlarmSetting, ScheduleEvent } from '../lib/types';
import { alarmLabel, newAlarm, OFFSET_OPTIONS, RINGTONES } from '../lib/types';
import { formatTime12h } from '../lib/parseSchedule';
import PrimaryButton from '../components/PrimaryButton';
import Toggle from '../components/Toggle';
import { colors, offsetLabel, offsetShort, radius, shadow, spacing, subtractMinutes } from '../theme';

type Props = {
  event: ScheduleEvent;
  onBack: () => void;
  onSave: (event: ScheduleEvent) => void;
};

const SNOOZE_STEPS = [5, 10, 15, 20];
const MIN_CUSTOM_OFFSET_MINUTES = 1;
const MAX_CUSTOM_OFFSET_MINUTES = 1440; // 24 h — beyond this the alarm would fall in the past

export default function AlarmSettingsScreen({ event, onBack, onSave }: Props) {
  const [alarms, setAlarms] = useState<AlarmSetting[]>(event.alarms);
  const [selectedId, setSelectedId] = useState<string | null>(event.alarms[0]?.id ?? null);
  const [customMinutes, setCustomMinutes] = useState('');

  const selected = alarms.find((a) => a.id === selectedId) ?? alarms[0];

  const updateAlarm = (id: string, patch: Partial<AlarmSetting>) =>
    setAlarms((prev) =>
      prev.map((a) =>
        a.id === id
          ? { ...a, ...patch, label: patch.offsetMinutes !== undefined ? alarmLabel(patch.offsetMinutes) : a.label }
          : a,
      ),
    );

  const addAlarm = () => {
    const alarm = newAlarm(60);
    setAlarms((prev) => [...prev, alarm]);
    setSelectedId(alarm.id);
  };

  const save = () => {
    if (alarms.length === 0) {
      Alert.alert('No alarms', 'Add at least one alarm, or turn the event off from its detail page.');
      return;
    }
    onSave({ ...event, alarms });
  };

  const cycleSnooze = () => {
    if (!selected) return;
    const current = selected.snoozeMinutes;
    const next = SNOOZE_STEPS[(SNOOZE_STEPS.indexOf(current) + 1) % SNOOZE_STEPS.length];
    updateAlarm(selected.id, { snoozeMinutes: next });
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 32 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Pressable onPress={onBack} hitSlop={12} style={{ paddingRight: 12 }}>
            <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>{'< '}</Text>
          </Pressable>
          <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>Alarm settings</Text>
        </View>

        {/* event chip */}
        <View
          style={{
            backgroundColor: colors.chipBg,
            borderRadius: radius.pill,
            paddingVertical: 12,
            alignItems: 'center',
            marginTop: 16,
          }}
        >
          <Text style={{ fontSize: 14, fontWeight: '600', color: colors.navy }}>
            {event.title} · {formatTime12h(event.startTime)}
          </Text>
        </View>

        {/* wake-up offset — edits the selected alarm */}
        <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink, marginTop: 24 }}>Wake me up</Text>
        <Text style={{ fontSize: 13, color: colors.muted, marginTop: 4 }}>How early before the event?</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 12 }}>
          {OFFSET_OPTIONS.map((minutes) => {
            const isSelected = !!selected && selected.offsetMinutes === minutes;
            return (
              <Pressable
                key={minutes}
                disabled={!selected}
                onPress={() => selected && updateAlarm(selected.id, { offsetMinutes: minutes })}
                style={{
                  height: 48,
                  minWidth: 56,
                  borderRadius: 24,
                  backgroundColor: isSelected ? colors.navy : colors.white,
                  borderWidth: 1,
                  borderColor: isSelected ? colors.navy : colors.line,
                  alignItems: 'center',
                  justifyContent: 'center',
                  paddingHorizontal: 14,
                  marginRight: 8,
                  marginBottom: 8,
                }}
              >
                <Text
                  style={{ fontSize: 14, fontWeight: isSelected ? '600' : '500', color: isSelected ? colors.white : colors.ink }}
                >
                  {offsetShort(minutes)}
                </Text>
              </Pressable>
            );
          })}
          <Pressable
            disabled={!selected}
            onPress={() => {
              const mins = Number(customMinutes);
              if (!Number.isFinite(mins) || mins < MIN_CUSTOM_OFFSET_MINUTES || mins > MAX_CUSTOM_OFFSET_MINUTES) {
                Alert.alert('Custom time', 'Type 1–1440 minutes.');
                return;
              }
              if (selected) updateAlarm(selected.id, { offsetMinutes: mins });
            }}
            style={{
              height: 48,
              minWidth: 84,
              borderRadius: 24,
              backgroundColor: colors.white,
              borderWidth: 1,
              borderColor: colors.line,
              alignItems: 'center',
              justifyContent: 'center',
              paddingHorizontal: 14,
              marginRight: 8,
              marginBottom: 8,
            }}
          >
            <Text style={{ fontSize: 14, fontWeight: '500', color: colors.ink }}>Custom</Text>
          </Pressable>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 4 }}>
          <Text style={{ fontSize: 13, color: colors.muted, marginRight: 8 }}>Custom minutes:</Text>
          <TextInput
            value={customMinutes}
            onChangeText={(v) => setCustomMinutes(v.replace(/[^0-9]/g, ''))}
            placeholder="45"
            placeholderTextColor={colors.muted}
            keyboardType="number-pad"
            style={{
              width: 72,
              backgroundColor: colors.card,
              borderRadius: radius.sm,
              borderWidth: 1,
              borderColor: colors.border,
              paddingHorizontal: 12,
              paddingVertical: 10,
              fontSize: 15,
              color: colors.ink,
            }}
          />
          <Text style={{ fontSize: 13, color: colors.muted, marginLeft: 8 }}>min before</Text>
        </View>
        {selected && (
          <Text style={{ fontSize: 13, color: colors.navy, marginTop: 8 }}>
            Editing the {offsetLabel(selected.offsetMinutes)} alarm — it rings at{' '}
            {formatTime12h(subtractMinutes(event.startTime, selected.offsetMinutes))}.
          </Text>
        )}

        {/* multiple alarms */}
        <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink, marginTop: 24, marginBottom: 12 }}>
          Multiple alarms
        </Text>
        {alarms.map((alarm, i) => (
          <Pressable
            key={alarm.id}
            onPress={() => setSelectedId(alarm.id)}
            style={{
              backgroundColor: colors.card,
              borderRadius: radius.lg,
              borderWidth: selectedId === alarm.id ? 2 : 1,
              borderColor: selectedId === alarm.id ? colors.navy : colors.border,
              padding: 16,
              marginBottom: 12,
              flexDirection: 'row',
              alignItems: 'center',
              ...shadow,
            }}
          >
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 15, fontWeight: '600', color: colors.ink }}>
                Alarm {i + 1} · {formatTime12h(subtractMinutes(event.startTime, alarm.offsetMinutes))}
              </Text>
              <Text style={{ fontSize: 12, color: colors.muted, marginTop: 2 }}>
                {offsetLabel(alarm.offsetMinutes)}
              </Text>
            </View>
            <Toggle
              value={alarm.enabled}
              onChange={(on) => updateAlarm(alarm.id, { enabled: on })}
              label={`Alarm ${i + 1} for ${event.title}`}
            />
          </Pressable>
        ))}
        <Pressable
          onPress={addAlarm}
          style={{
            height: 48,
            borderRadius: 24,
            borderWidth: 1.5,
            borderColor: colors.navy,
            borderStyle: 'dashed',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Text style={{ fontSize: 14, fontWeight: '600', color: colors.navy }}>+ Add another alarm</Text>
        </Pressable>

        {/* ringtone — applies to the selected alarm */}
        <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink, marginTop: 24, marginBottom: 12 }}>
          Ringtone
        </Text>
        {RINGTONES.map((tone) => {
          const isSelected = !!selected && selected.ringtoneId === tone.id;
          return (
            <Pressable
              key={tone.id}
              disabled={!selected}
              onPress={() => selected && updateAlarm(selected.id, { ringtoneId: tone.id })}
              style={{
                backgroundColor: colors.card,
                borderRadius: radius.lg,
                borderWidth: 1,
                borderColor: colors.border,
                padding: 16,
                marginBottom: 12,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                ...shadow,
              }}
            >
              <View>
                <Text style={{ fontSize: 15, fontWeight: '600', color: colors.ink }}>{tone.name}</Text>
                <Text style={{ fontSize: 12, color: colors.muted, marginTop: 2 }}>Built-in</Text>
              </View>
              {isSelected && <Text style={{ fontSize: 16, fontWeight: '700', color: colors.navy }}>✓</Text>}
            </Pressable>
          );
        })}
        <Pressable
          onPress={() =>
            Alert.alert('Upload your own ringtone', 'Custom ringtone upload is not available in this build yet.')
          }
          style={{
            backgroundColor: colors.card,
            borderRadius: radius.lg,
            borderWidth: 1,
            borderColor: colors.border,
            padding: 16,
            marginBottom: 12,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            ...shadow,
          }}
        >
          <Text style={{ fontSize: 14, fontWeight: '600', color: colors.navy }}>Upload your own ringtone</Text>
          <Text style={{ fontSize: 20, fontWeight: '700', color: colors.navy }}>+</Text>
        </Pressable>

        {/* snooze — for the selected alarm */}
        <View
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
          <Text style={{ fontSize: 15, fontWeight: '600', color: colors.ink }}>Snooze</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Pressable onPress={cycleSnooze} disabled={!selected} hitSlop={8} style={{ paddingHorizontal: 8 }}>
              <Text style={{ fontSize: 12, color: colors.navy }}>{selected ? `${selected.snoozeMinutes} min — tap to change` : ''}</Text>
            </Pressable>
            <Toggle
              value={(selected?.snoozeMinutes ?? 0) > 0}
              onChange={(on) => selected && updateAlarm(selected.id, { snoozeMinutes: on ? 10 : 0 })}
              label="Snooze"
            />
          </View>
        </View>

        {/* power note */}
        <View
          style={{
            backgroundColor: colors.amberSoft,
            borderRadius: radius.md,
            padding: 16,
            marginTop: 20,
          }}
        >
          <Text style={{ fontSize: 13, fontWeight: '600', color: colors.ink }}>
            Rings on Silent &amp; Do Not Disturb
          </Text>
          <Text style={{ fontSize: 11, color: colors.ink, marginTop: 4 }}>
            Keep your phone on — alarms can&apos;t ring when it is off.
          </Text>
        </View>

        <View style={{ marginTop: 20 }}>
          <PrimaryButton title="Save alarms" onPress={save} />
        </View>
      </ScrollView>
    </View>
  );
}
