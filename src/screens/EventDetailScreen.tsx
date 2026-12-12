import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Alert, BackHandler, KeyboardAvoidingView, Platform, Pressable, SafeAreaView, ScrollView, Text, TextInput, View } from 'react-native';
import type { AlarmSetting, ScheduleEvent } from '../lib/types';
import type { ScheduleOutcome } from '../lib/notifications';
import { detailFormIsDirty, formFieldsFromEvent } from '../lib/detailForm';
import { alarmLabel, RINGTONES } from '../lib/types';
import { MS_PER_MINUTE } from '../lib/constants';
import { fieldErrors, deriveEndTimeNextDay, durationWarning, type EventField } from '../lib/validateEvent';
import { requestDiscardConfirmation, shouldPromptDiscard } from '../lib/discardPrompt';
import { alarmTimeDisplay } from '../lib/alarmTimes';
import { toLocalIsoDate } from '../lib/dates';
import { formatDateLong, formatTime12h } from '../lib/parseSchedule';
import { clockLinkFor, openClockLink } from '../lib/clockLink';
import PrimaryButton from '../components/PrimaryButton';
import SchedulingStatusBanner from '../components/SchedulingStatusBanner';
import Toggle from '../components/Toggle';
import { colors, radius, repeatLabel, shadow, spacing, WEEKDAYS_FULL, WEEKDAYS_SHORT } from '../theme';

type Props = {
  event: ScheduleEvent;
  onBack: () => void;
  onUpdate: (event: ScheduleEvent) => Promise<boolean>;
  onDelete: (event: ScheduleEvent) => void;
  onOpenSettings: (event: ScheduleEvent) => void;
  onToggleAlarm: (event: ScheduleEvent, alarm: AlarmSetting, next: boolean) => Promise<void>;
  onToggleRepeat: (event: ScheduleEvent, next: boolean) => Promise<void>;
  /** Latest scheduling outcome — Detail is the retry path, so the status shows here too (C5/S33). */
  scheduleOutcome?: ScheduleOutcome | null;
};

export default function EventDetailScreen({ event, onBack, onUpdate, onDelete, onOpenSettings, onToggleAlarm, onToggleRepeat, scheduleOutcome }: Props) {
  const [editing, setEditing] = useState(false);
  /** True while a Repeats reschedule is in flight — the toggle is disabled until it settles (W9). */
  const [repeatBusy, setRepeatBusy] = useState(false);
  /** True while a save is in flight — "Save changes" cannot double-fire (S15). */
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState(event.title);
  const [date, setDate] = useState(event.date);
  const [startTime, setStartTime] = useState(event.startTime);
  const [endTime, setEndTime] = useState(event.endTime);
  const [location, setLocation] = useState(event.location);
  const [repeatDays, setRepeatDays] = useState<number[]>(event.repeatWeekdays);
  /** D13/W46: validation errors shown inline next to their fields. */
  const [formErrors, setFormErrors] = useState<Partial<Record<EventField, string>>>({});
  const titleRef = useRef<ComponentRef<typeof TextInput>>(null);
  const dateRef = useRef<ComponentRef<typeof TextInput>>(null);
  const startRef = useRef<ComponentRef<typeof TextInput>>(null);
  const endRef = useRef<ComponentRef<typeof TextInput>>(null);
  const locationRef = useRef<ComponentRef<typeof TextInput>>(null);

  /** Clears one field's inline error as soon as the user retypes. */
  const clearError = (field: EventField) =>
    setFormErrors((prev) => {
      if (!(field in prev)) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });

  /** D3/W7: the edit form follows the event prop — a Repeat toggle
   * landing while this screen is open shows up in the day chips the
   * next time Edit opens, instead of the form holding stale days.
   * While the user is mid-edit the form is left alone, so an alarm
   * toggle landing underneath never wipes typed edits. */
  useEffect(() => {
    if (editing) return;
    const fields = formFieldsFromEvent(event);
    setTitle(fields.title);
    setDate(fields.date);
    setStartTime(fields.startTime);
    setEndTime(fields.endTime);
    setLocation(fields.location);
    setRepeatDays(fields.repeatDays);
  }, [event, editing]);

  /** D6/W36: Android Back prompts before an in-progress edit is lost.
   * A clean screen returns false so App's handler navigates home.
   * R7-W9: the prompt is the one shared helper, so the copy matches
   * every other back path. */
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      const dirty =
        editing &&
        detailFormIsDirty({ title, date, startTime, endTime, location, repeatDays }, event);
      if (shouldPromptDiscard(dirty)) {
        requestDiscardConfirmation(dirty, onBack);
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [editing, title, date, startTime, endTime, location, repeatDays, event, onBack]);

  /** R7-W9: the header Back goes through the same shared discard prompt
   * as hardware Back — iOS has no hardware Back, so before this the
   * prompt never appeared there. Clean goes straight back. */
  const handleBack = () => {
    const dirty =
      editing &&
      detailFormIsDirty({ title, date, startTime, endTime, location, repeatDays }, event);
    requestDiscardConfirmation(dirty, onBack);
  };

  const firstAlarm = event.alarms.find((a) => a.enabled) ?? event.alarms[0];
  const ringtoneName =
    RINGTONES.find((r) => r.id === firstAlarm?.ringtoneId)?.name ?? 'Morning Bell';

  /** R7 W5: non-blocking duration warning on the edit form — warns
   * only, never blocks the save. Derived from the edited times, so a
   * 23:30–00:30 event edited to start 08:00 warns about the 16.5 h
   * stretch instead of saving silently. */
  const longWarning = editing
    ? durationWarning(startTime, endTime, deriveEndTimeNextDay(startTime, endTime))
    : null;

  /** Cancel discards every typed edit (W5): the form is re-derived
   * from the current event props, so reopening Edit shows the
   * original title, date, times, location, and repeat days. */
  const cancelEdit = () => {
    const fields = formFieldsFromEvent(event);
    setTitle(fields.title);
    setDate(fields.date);
    setStartTime(fields.startTime);
    setEndTime(fields.endTime);
    setLocation(fields.location);
    setRepeatDays(fields.repeatDays);
    setEditing(false);
  };

  const saveEdit = async () => {
    if (saving) return;
    // R6 W8: the late-night flag is derived from the edited times on
    // every save, never carried from the original event — a stale flag
    // from the stored event must not ride along.
    const endTimeNextDay = deriveEndTimeNextDay(startTime, endTime);
    // S26: the past-date check knows the stored date/time, so a
    // title-only edit of a past event is allowed; the derived flag
    // keeps a saved late-night event from being refused by its
    // wrapping end time (Phase B residual).
    // D13/W46: every error renders inline next to its field; the
    // Alert survives only as a fallback for an unmappable error.
    const errors = fieldErrors(
      {
        title,
        date,
        startTime,
        endTime,
        endTimeNextDay,
        // S37: the location and repeat days the form holds are validated
        // too — a bad day or an over-long location must not save.
        location,
        repeatWeekdays: repeatDays,
      },
      {
        original: {
          date: event.date,
          startTime: event.startTime,
          endTime: event.endTime,
          endTimeNextDay: event.endTimeNextDay,
        },
      },
    );
    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      return;
    }
    setFormErrors({});
    setSaving(true);
    try {
      // The derived flag is set AFTER the spread so the stale flag
      // from the stored event cannot ride along.
      const ok = await onUpdate({ ...event, title: title.trim(), date, startTime, endTime, endTimeNextDay, location: location.trim(), repeatWeekdays: repeatDays });
      if (ok) setEditing(false);
    } finally {
      setSaving(false);
    }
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
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Pressable onPress={handleBack} hitSlop={12} style={{ paddingRight: 12 }} accessibilityLabel="Back" accessibilityRole="button">
              <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>{'< '}</Text>
            </Pressable>
            <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>Event</Text>
          </View>
          <Pressable onPress={() => (editing ? cancelEdit() : setEditing(true))} hitSlop={12}>
            <Text style={{ fontSize: 14, fontWeight: '600', color: colors.navy }}>{editing ? 'Cancel' : 'Edit'}</Text>
          </Pressable>
        </View>

        <SchedulingStatusBanner outcome={scheduleOutcome ?? null} />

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
              <TextInput
                ref={titleRef}
                value={title}
                onChangeText={(v) => { setTitle(v); clearError('title'); }}
                accessibilityLabel="Event title"
                returnKeyType="next"
                onSubmitEditing={() => dateRef.current?.focus()}
                style={[field, formErrors.title ? errorField : null]}
              />
              {formErrors.title ? <Text style={errorText}>{formErrors.title}</Text> : null}
              <View style={{ flexDirection: 'row', marginTop: 12 }}>
                <View style={{ flex: 1, marginRight: 8 }}>
                  <Text style={label}>DATE</Text>
                  <TextInput
                    ref={dateRef}
                    value={date}
                    onChangeText={(v) => { setDate(v); clearError('date'); }}
                    accessibilityLabel="Event date"
                    placeholder={toLocalIsoDate(new Date())}
                    keyboardType="numbers-and-punctuation"
                    returnKeyType="next"
                    onSubmitEditing={() => startRef.current?.focus()}
                    style={[field, formErrors.date ? errorField : null]}
                  />
                  {formErrors.date ? <Text style={errorText}>{formErrors.date}</Text> : null}
                </View>
                <View style={{ flex: 1, marginRight: 8 }}>
                  <Text style={label}>START</Text>
                  <TextInput
                    ref={startRef}
                    value={startTime}
                    onChangeText={(v) => { setStartTime(v); clearError('startTime'); }}
                    accessibilityLabel="Start time"
                    placeholder="08:00"
                    keyboardType="numbers-and-punctuation"
                    returnKeyType="next"
                    onSubmitEditing={() => endRef.current?.focus()}
                    style={[field, formErrors.startTime ? errorField : null]}
                  />
                  {formErrors.startTime ? <Text style={errorText}>{formErrors.startTime}</Text> : null}
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={label}>END</Text>
                  <TextInput
                    ref={endRef}
                    value={endTime}
                    onChangeText={(v) => { setEndTime(v); clearError('endTime'); }}
                    accessibilityLabel="End time"
                    placeholder="10:00"
                    keyboardType="numbers-and-punctuation"
                    returnKeyType="next"
                    onSubmitEditing={() => locationRef.current?.focus()}
                    style={[field, formErrors.endTime ? errorField : null]}
                  />
                  {formErrors.endTime ? <Text style={errorText}>{formErrors.endTime}</Text> : null}
                </View>
              </View>
              {longWarning ? <Text style={warningText}>{longWarning}</Text> : null}
              <Text style={[label, { marginTop: 12 }]}>LOCATION</Text>
              <TextInput
                ref={locationRef}
                value={location}
                onChangeText={(v) => { setLocation(v); clearError('location'); }}
                accessibilityLabel="Location"
                placeholder="Room 204"
                returnKeyType="done"
                onSubmitEditing={() => void saveEdit()}
                style={[field, formErrors.location ? errorField : null]}
              />
              {formErrors.location ? <Text style={errorText}>{formErrors.location}</Text> : null}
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
                disabled={repeatBusy}
                onChange={(on) => {
                  setRepeatBusy(true);
                  void onToggleRepeat(event, on).finally(() => setRepeatBusy(false));
                }}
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
                    accessibilityLabel={`Repeat on ${WEEKDAYS_FULL[day]}`}
                    accessibilityRole="checkbox"
                    accessibilityState={{checked: on}}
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
                      {on ? '✓ ' : ''}{name}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}
          {editing && formErrors.repeatWeekdays ? (
            <Text style={errorText}>{formErrors.repeatWeekdays}</Text>
          ) : null}
        </View>

        {editing && (
          <View style={{ marginTop: 16 }}>
            <PrimaryButton title={saving ? 'Saving…' : 'Save changes'} onPress={saveEdit} disabled={saving} />
          </View>
        )}

        {/* alarms */}
        <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink, marginTop: 20, marginBottom: 12 }}>
          Alarms
        </Text>
        {event.alarms.map((alarm, i) => {
          // S19: when the offset pushes the ring onto the previous day,
          // the date is shown alongside the time.
          const [sh, sm] = event.startTime.split(':').map(Number);
          const [y, mo, d] = event.date.split('-').map(Number);
          const ringDate = new Date(
            new Date(y, mo - 1, d, sh, sm, 0, 0).getTime() - alarm.offsetMinutes * MS_PER_MINUTE,
          );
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
                    Alarm {i + 1} — {alarmTimeDisplay(ringDate, event.date)}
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

        {/* edit / delete — hidden while editing (R7-W17): the "Edit
         * event" button is dead there (editing is already on), and the
         * header Edit/Cancel toggle is the single edit control while
         * "Save changes" is the only filled navy primary. */}
        {!editing && (
          <View style={{ flexDirection: 'row', marginTop: 20 }}>
            <View style={{ flex: 1, marginRight: 8 }}>
              <PrimaryButton title="Edit event" onPress={() => setEditing(true)} />
            </View>
            <View style={{ flex: 1, marginLeft: 8 }}>
              <PrimaryButton title="Delete" variant="dangerOutline" onPress={confirmDelete} />
            </View>
          </View>
        )}
        <Text style={{ fontSize: 13, color: colors.muted, textAlign: 'center', marginTop: 16 }}>
          Changes update the alarm automatically.
        </Text>
      </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const label = { fontSize: 13, fontWeight: '600', color: colors.muted } as const;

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

/** Red border on a field whose inline error is showing (D13). */
const errorField = { borderColor: colors.danger, borderWidth: 1 } as const;

/** Inline field error text (D13). */
const errorText = { fontSize: 13, color: colors.danger, marginTop: 4 } as const;

/** Non-blocking duration warning text (R7 W5) — amber, not red: the
 * edit still saves, the warning only asks the user to double-check. */
const warningText = { fontSize: 13, color: colors.amberDark, marginTop: 4 } as const;
