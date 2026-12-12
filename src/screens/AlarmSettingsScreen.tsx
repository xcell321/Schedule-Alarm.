import { useEffect, useRef, useState } from 'react';
import { Alert, BackHandler, KeyboardAvoidingView, Platform, Pressable, SafeAreaView, ScrollView, Text, TextInput, View } from 'react-native';
import type { AlarmSetting, ScheduleEvent } from '../lib/types';
import type { ScheduleOutcome } from '../lib/notifications';
import { requestDiscardConfirmation, shouldPromptDiscard } from '../lib/discardPrompt';
import { alarmLabel, newAlarm, OFFSET_OPTIONS, RINGTONES } from '../lib/types';
import { formatTime12h } from '../lib/parseSchedule';
import { createSaveGuard } from '../lib/detailForm';
import { cycleSnoozeMinutes, disableSnooze, enableSnooze } from '../lib/snooze';
import PrimaryButton from '../components/PrimaryButton';
import SchedulingStatusBanner from '../components/SchedulingStatusBanner';
import Toggle from '../components/Toggle';
import { colors, offsetLabel, offsetShort, radius, shadow, spacing, subtractMinutes } from '../theme';

type Props = {
  event: ScheduleEvent;
  onBack: () => void;
  onSave: (event: ScheduleEvent) => void;
  /** Latest scheduling outcome — the status is visible from Settings too (C5/S25). */
  scheduleOutcome?: ScheduleOutcome | null;
};

const MIN_CUSTOM_OFFSET_MINUTES = 1;
const MAX_CUSTOM_OFFSET_MINUTES = 1440; // 24 h — beyond this the alarm would fall in the past

export default function AlarmSettingsScreen({ event, onBack, onSave, scheduleOutcome }: Props) {
  const [alarms, setAlarms] = useState<AlarmSetting[]>(event.alarms);
  const [selectedId, setSelectedId] = useState<string | null>(event.alarms[0]?.id ?? null);
  const [customMinutes, setCustomMinutes] = useState('');
  /** D10/W42: the snooze value remembered when the Toggle turns it
   * off, so turning it back on restores the cycled value. */
  const [prevSnooze, setPrevSnooze] = useState<number | null>(null);
  /** D13/W46: the custom-minutes error, shown inline under the input. */
  const [customError, setCustomError] = useState<string | null>(null);
  /** D10/S66: in-flight guard for "Save alarms". */
  const [saving, setSaving] = useState(false);
  const saveGuardRef = useRef(createSaveGuard());

  const selected = alarms.find((a) => a.id === selectedId) ?? alarms[0];

  /** R6 W11: Back prompts only when the alarms differ from the saved
   * event — a clean Back goes straight back, like Detail's discard
   * prompt (EventDetailScreen) but for alarm edits. R7-W9: the prompt
   * itself is the one shared helper, so the copy matches every other
   * back path. */
  const isDirty = JSON.stringify(alarms) !== JSON.stringify(event.alarms);
  const handleBack = () => {
    requestDiscardConfirmation(isDirty, onBack);
  };

  /** R7-W9: Android hardware Back goes through the same shared discard
   * prompt as the header Back — before this the screen had 0
   * BackHandler hits, so a dirty hardware Back went straight to Detail
   * with no prompt. A clean Back returns false so App's handler
   * navigates back to Detail. */
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (shouldPromptDiscard(isDirty)) {
        requestDiscardConfirmation(isDirty, onBack);
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [isDirty, onBack]);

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
    if (!saveGuardRef.current.tryStart()) return;
    setSaving(true);
    try {
      if (alarms.length === 0) {
        Alert.alert('No alarms', 'Add at least one alarm, or turn the event off from its detail page.');
        return;
      }
      onSave({ ...event, alarms });
    } finally {
      saveGuardRef.current.finish();
      setSaving(false);
    }
  };

  /** D13: applies the custom-minutes value, or reports the problem
   * inline next to the input instead of an Alert. */
  const applyCustom = () => {
    const mins = Number(customMinutes);
    if (!Number.isFinite(mins) || mins < MIN_CUSTOM_OFFSET_MINUTES || mins > MAX_CUSTOM_OFFSET_MINUTES) {
      setCustomError('Type 1–1440 minutes.');
      return;
    }
    setCustomError(null);
    if (selected) updateAlarm(selected.id, { offsetMinutes: mins });
  };

  const cycleSnooze = () => {
    if (!selected) return;
    updateAlarm(selected.id, { snoozeMinutes: cycleSnoozeMinutes(selected.snoozeMinutes) });
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Pressable onPress={handleBack} hitSlop={12} style={{ paddingRight: 12 }} accessibilityLabel="Back" accessibilityRole="button">
            <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>{'< '}</Text>
          </Pressable>
          <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>Alarm settings</Text>
        </View>

        <View style={{ marginTop: 12 }}>
          <SchedulingStatusBanner outcome={scheduleOutcome ?? null} />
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
                style={({ pressed }) => ({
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
                  opacity: pressed ? 0.8 : 1,
                })}
              >
                <Text
                  style={{ fontSize: 14, fontWeight: isSelected ? '600' : '500', color: isSelected ? colors.white : colors.ink }}
                >
                  {offsetShort(minutes)}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 4 }}>
          <Text style={{ fontSize: 13, color: colors.muted, marginRight: 8 }}>Custom minutes:</Text>
          <TextInput
            value={customMinutes}
            accessibilityLabel="Custom minutes"
            onChangeText={(v) => {
              setCustomMinutes(v.replace(/[^0-9]/g, ''));
              setCustomError(null);
            }}
            placeholder="45"
            returnKeyType="done"
            onSubmitEditing={applyCustom}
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
        {customError ? (
          <Text style={{ fontSize: 13, color: colors.danger, marginTop: 4 }}>{customError}</Text>
        ) : null}
        {/* S54: the Custom button sits below the input it acts on. */}
        <View style={{ marginTop: 12 }}>
          <Pressable
            disabled={!selected}
            onPress={applyCustom}
            style={({ pressed }) => ({
              height: 48,
              minWidth: 84,
              borderRadius: 24,
              backgroundColor: colors.white,
              borderWidth: 1,
              borderColor: colors.line,
              alignItems: 'center',
              justifyContent: 'center',
              paddingHorizontal: 14,
              opacity: pressed ? 0.8 : 1,
            })}
          >
            <Text style={{ fontSize: 14, fontWeight: '500', color: colors.ink }}>Custom</Text>
          </Pressable>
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
        {/* S69: with no alarms the empty state is tappable and explains
        why the controls below are disabled. */}
        {alarms.length === 0 && (
          <Pressable
            onPress={addAlarm}
            accessibilityRole="button"
            accessibilityLabel="No alarms yet — tap to add one"
            style={({ pressed }) => ({
              backgroundColor: colors.card,
              borderRadius: radius.lg,
              borderWidth: 1,
              borderColor: colors.border,
              padding: 16,
              marginBottom: 12,
              alignItems: 'center',
              opacity: pressed ? 0.85 : 1,
              ...shadow,
            })}
          >
            <Text style={{ fontSize: 15, fontWeight: '600', color: colors.navy }}>
              No alarms yet — tap to add one
            </Text>
            <Text style={{ fontSize: 13, color: colors.muted, marginTop: 4, textAlign: 'center' }}>
              The alarm controls below are disabled until there is an alarm to edit.
            </Text>
          </Pressable>
        )}
        {alarms.map((alarm, i) => (
          // S59: the card is a View, not a Pressable — the Toggle is a
          // sibling of the select area, so tapping it never also fires
          // the card's select handler.
          <View
            key={alarm.id}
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
            <Pressable
              onPress={() => setSelectedId(alarm.id)}
              accessibilityRole="button"
              accessibilityLabel={`Select alarm ${i + 1}`}
              style={({ pressed }) => ({ flex: 1, opacity: pressed ? 0.7 : 1 })}
            >
              <Text style={{ fontSize: 15, fontWeight: '600', color: colors.ink }}>
                Alarm {i + 1} · {formatTime12h(subtractMinutes(event.startTime, alarm.offsetMinutes))}
              </Text>
              <Text style={{ fontSize: 13, color: colors.muted, marginTop: 2 }}>
                {offsetLabel(alarm.offsetMinutes)}
              </Text>
            </Pressable>
            <Toggle
              value={alarm.enabled}
              onChange={(on) => updateAlarm(alarm.id, { enabled: on })}
              label={`Alarm ${i + 1} for ${event.title}`}
            />
          </View>
        ))}
        <Pressable
          onPress={addAlarm}
          style={({ pressed }) => ({
            height: 48,
            borderRadius: 24,
            borderWidth: 1.5,
            borderColor: colors.navy,
            borderStyle: 'dashed',
            alignItems: 'center',
            justifyContent: 'center',
            opacity: pressed ? 0.8 : 1,
          })}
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
              style={({ pressed }) => ({
                backgroundColor: colors.card,
                borderRadius: radius.lg,
                borderWidth: 1,
                borderColor: colors.border,
                padding: 16,
                marginBottom: 12,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                opacity: pressed ? 0.85 : 1,
                ...shadow,
              })}
            >
              <View>
                <Text style={{ fontSize: 15, fontWeight: '600', color: colors.ink }}>{tone.name}</Text>
                <Text style={{ fontSize: 13, color: colors.muted, marginTop: 2 }}>Built-in</Text>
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
            <Pressable onPress={cycleSnooze} disabled={!selected} hitSlop={8} style={({ pressed }) => ({ paddingHorizontal: 8, opacity: pressed ? 0.7 : 1 })}>
              <Text style={{ fontSize: 13, color: colors.navy }}>{selected ? `${selected.snoozeMinutes} min — tap to change` : ''}</Text>
            </Pressable>
            <Toggle
              value={(selected?.snoozeMinutes ?? 0) > 0}
              onChange={(on) => {
                if (!selected) return;
                if (on) {
                  // W42: re-enable restores the value remembered at
                  // turn-off (e.g. a cycled 15), never a hardcoded 10.
                  updateAlarm(selected.id, { snoozeMinutes: enableSnooze(prevSnooze) });
                } else {
                  const { stored } = disableSnooze(selected.snoozeMinutes);
                  setPrevSnooze(stored);
                  updateAlarm(selected.id, { snoozeMinutes: 0 });
                }
              }}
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
            Rings on Silent — Do Not Disturb not guaranteed
          </Text>
          <Text style={{ fontSize: 13, color: colors.ink, marginTop: 4 }}>
            The alarm channel asks to bypass Do Not Disturb, but the app has not been granted DND access — on
            Android 12+, alarms are best-effort and Doze can delay them. Keep your phone on — alarms can&apos;t ring
            when it is off.
          </Text>
        </View>

        <View style={{ marginTop: 20 }}>
          <PrimaryButton title={saving ? 'Saving…' : 'Save alarms'} onPress={save} disabled={saving} />
        </View>
      </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
