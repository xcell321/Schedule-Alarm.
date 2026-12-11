import { useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import type { AlarmSetting, ScheduleEvent } from '../lib/types';
import { formatDateLong, formatTime12h } from '../lib/parseSchedule';
import { computeAlarmTimes, occursOn } from '../lib/alarmTimes';
import { addDaysIso, monthGridFor, toLocalIsoDate, weekDates } from '../lib/dates';
import BottomNav, { type NavTab } from '../components/BottomNav';
import EventCard from '../components/EventCard';
import Logo from '../components/Logo';
import Toggle from '../components/Toggle';
import { colors, hhmm, radius, shadow, spacing } from '../theme';

// Monday-first weekday labels for the week strip (weekDates is Monday-first).
const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

type Props = {
  events: ScheduleEvent[];
  onOpenEvent: (event: ScheduleEvent) => void;
  onAdd: () => void;
  onToggleAlarm: (event: ScheduleEvent, alarm: AlarmSetting, next: boolean) => Promise<void>;
  onRequestPermissions: () => Promise<boolean | undefined>;
  /** Latest scheduling outcome; Task 9 renders the status banner from it. */
  alarmStatus?: 'ok' | 'denied' | 'failed' | 'unknown';
  /** Corrupt stored rows dropped by the last load; Task 13 renders the notice from it. */
  droppedCount?: number;
};

export default function HomeScreen({ events, onOpenEvent, onAdd, onToggleAlarm, onRequestPermissions, alarmStatus, droppedCount }: Props) {
  const [tab, setTab] = useState<NavTab>('home');
  const [selectedDate, setSelectedDate] = useState(() => toLocalIsoDate(new Date()));
  const [weekAnchor, setWeekAnchor] = useState(() => weekDates(toLocalIsoDate(new Date()))[0]);
  const [monthCursor, setMonthCursor] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  // Result of the last "Check alarm permissions" tap; null until checked.
  const [permissionResult, setPermissionResult] = useState<boolean | null>(null);

  const selectDate = (iso: string) => {
    setSelectedDate(iso);
    setWeekAnchor(weekDates(iso)[0]);
    const [year, month] = iso.split('-').map(Number);
    setMonthCursor({ year, month: month - 1 });
  };

  const shiftWeek = (days: number) => {
    setWeekAnchor((anchor) => addDaysIso(anchor, days));
    setSelectedDate((date) => addDaysIso(date, days));
  };

  const shiftMonth = (delta: number) => {
    setMonthCursor(({ year, month }) => {
      const d = new Date(year, month + delta, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  };

  const goToday = () => selectDate(toLocalIsoDate(new Date()));

  /** Awaits the permission request and shows the one-line result. An
   * undefined result (the request itself failed) reads as not allowed. */
  const handleCheckPermissions = async () => {
    const granted = await onRequestPermissions();
    setPermissionResult(granted ?? false);
  };

  const weekLabel = new Date(
    Number(weekAnchor.slice(0, 4)),
    Number(weekAnchor.slice(5, 7)) - 1,
    1,
  ).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const monthLabel = new Date(monthCursor.year, monthCursor.month, 1).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
  });

  const dayEvents = useMemo(
    () => events.filter((e) => occursOn(e, selectedDate)).sort((a, b) => a.startTime.localeCompare(b.startTime)),
    [events, selectedDate],
  );

  const upcoming = useMemo(() => {
    const rows: { event: ScheduleEvent; alarm: AlarmSetting; at: Date }[] = [];
    for (const event of events) {
      for (const { alarm, at } of computeAlarmTimes(event)) rows.push({ event, alarm, at });
    }
    return rows.sort((a, b) => a.at.getTime() - b.at.getTime()).slice(0, 4);
  }, [events]);

  const monthEvents = useMemo(() => {
    const set = new Set<number>();
    const daysInMonth = new Date(monthCursor.year, monthCursor.month + 1, 0).getDate();
    for (let day = 1; day <= daysInMonth; day++) {
      const iso = toLocalIsoDate(new Date(monthCursor.year, monthCursor.month, day));
      if (events.some((e) => occursOn(e, iso))) set.add(day);
    }
    return set;
  }, [events, monthCursor]);

  const isToday = selectedDate === toLocalIsoDate(new Date());
  const dayHeading = isToday ? 'Today' : formatDateLong(selectedDate);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 24 }}>
        {/* header */}
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Logo size={36} />
          <View style={{ marginLeft: 12, flex: 1 }}>
            <Text style={{ fontSize: 14, color: colors.muted }}>Good morning,</Text>
            <Text style={{ fontSize: 30, fontWeight: '700', color: colors.ink }}>Edsiel</Text>
          </View>
          <View
            style={{
              width: 44,
              height: 44,
              borderRadius: 22,
              backgroundColor: colors.navy,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text style={{ fontSize: 18, fontWeight: '700', color: colors.white }}>E</Text>
          </View>
        </View>

        {tab === 'home' && (
          <>
            <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 24 }}>
              <Pressable
                onPress={() => shiftWeek(-7)}
                accessibilityLabel="Previous week"
                accessibilityRole="button"
                style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
              >
                <Text style={{ fontSize: 20, fontWeight: '600', color: colors.navy }}>‹</Text>
              </Pressable>
              <Text style={{ flex: 1, textAlign: 'center', fontSize: 13, fontWeight: '600', color: colors.muted }}>
                {weekLabel}
              </Text>
              <Pressable
                onPress={goToday}
                accessibilityLabel="Go to today"
                accessibilityRole="button"
                style={{ height: 44, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' }}
              >
                <Text style={{ fontSize: 13, fontWeight: '600', color: colors.navy }}>Today</Text>
              </Pressable>
              <Pressable
                onPress={() => shiftWeek(7)}
                accessibilityLabel="Next week"
                accessibilityRole="button"
                style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
              >
                <Text style={{ fontSize: 20, fontWeight: '600', color: colors.navy }}>›</Text>
              </Pressable>
            </View>
            {/* week strip */}
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 10 }}>
              {weekDates(weekAnchor).map((date, i) => {
                const selected = date === selectedDate;
                return (
                  <Pressable
                    key={date}
                    onPress={() => selectDate(date)}
                    style={{
                      width: 44,
                      height: 58,
                      borderRadius: radius.sm,
                      backgroundColor: selected ? colors.navy : colors.white,
                      borderWidth: selected ? 0 : 1,
                      borderColor: colors.line,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Text style={{ fontSize: 11, fontWeight: '500', color: selected ? colors.white : colors.muted }}>
                      {WEEKDAY_LABELS[i]}
                    </Text>
                    <Text
                      style={{ fontSize: 15, fontWeight: '600', color: selected ? colors.white : colors.ink, marginTop: 2 }}
                    >
                      {Number(date.slice(8, 10))}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {/* today */}
            <View style={{ flexDirection: 'row', alignItems: 'baseline', marginTop: 24, marginBottom: 12 }}>
              <Text style={{ fontSize: 18, fontWeight: '700', color: colors.ink }}>{dayHeading}</Text>
              <Text style={{ fontSize: 13, color: colors.muted, marginLeft: 8 }}>
                {dayEvents.length === 0 ? 'No events' : `${dayEvents.length} event${dayEvents.length > 1 ? 's' : ''}`}
              </Text>
            </View>
            {dayEvents.length === 0 ? (
              <View
                style={{
                  backgroundColor: colors.card,
                  borderRadius: radius.lg,
                  borderWidth: 1,
                  borderColor: colors.border,
                  padding: 16,
                  ...shadow,
                }}
              >
                <Text style={{ fontSize: 14, color: colors.muted }}>Nothing scheduled for this day.</Text>
              </View>
            ) : (
              dayEvents.map((event, i) => (
                <EventCard
                  key={event.id}
                  event={event}
                  accent={i % 2 === 0 ? 'navy' : 'amber'}
                  onPress={() => onOpenEvent(event)}
                />
              ))
            )}

            {/* scheduling-status banner (B3): only when the alarm is not set */}
            {alarmStatus === 'denied' && (
              <View
                accessibilityRole="alert"
                style={{
                  backgroundColor: colors.amberSoft,
                  borderRadius: 18,
                  paddingVertical: 10,
                  paddingHorizontal: 16,
                  alignItems: 'center',
                  marginBottom: 12,
                }}
              >
                <Text style={{ fontSize: 12, color: colors.navy, textAlign: 'center' }}>
                  Alarms are off — notifications are denied. Turn them on in Settings.
                </Text>
              </View>
            )}
            {alarmStatus === 'failed' && (
              <View
                accessibilityRole="alert"
                style={{
                  backgroundColor: colors.amberSoft,
                  borderRadius: 18,
                  paddingVertical: 10,
                  paddingHorizontal: 16,
                  alignItems: 'center',
                  marginBottom: 12,
                }}
              >
                <Text style={{ fontSize: 12, color: colors.navy, textAlign: 'center' }}>
                  An alarm could not be scheduled — try again.
                </Text>
              </View>
            )}

            {/* dropped-corrupt-row notice (B4): one line, once per launch */}
            {droppedCount !== undefined && droppedCount > 0 && (
              <View
                accessibilityRole="alert"
                style={{
                  backgroundColor: colors.amberSoft,
                  borderRadius: 18,
                  paddingVertical: 10,
                  paddingHorizontal: 16,
                  alignItems: 'center',
                  marginBottom: 12,
                }}
              >
                <Text style={{ fontSize: 12, color: colors.navy, textAlign: 'center' }}>
                  {droppedCount === 1
                    ? '1 damaged event was removed.'
                    : `${droppedCount} damaged events were removed.`}
                </Text>
              </View>
            )}

            {/* upcoming alarms */}
            <Text style={{ fontSize: 18, fontWeight: '700', color: colors.ink, marginTop: 16, marginBottom: 12 }}>
              Upcoming alarms
            </Text>
            {upcoming.map(({ event, alarm, at }) => (
              <View
                key={alarm.id}
                style={{
                  backgroundColor: colors.card,
                  borderRadius: radius.md,
                  borderWidth: 1,
                  borderColor: colors.border,
                  padding: 16,
                  marginBottom: 12,
                  flexDirection: 'row',
                  alignItems: 'center',
                  ...shadow,
                }}
              >
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>
                    {formatTime12h(hhmm(at))}
                  </Text>
                  <Text style={{ fontSize: 13, color: colors.muted, marginTop: 2 }}>{event.title}</Text>
                </View>
                <Toggle
                  value={alarm.enabled}
                  onChange={(next) => void onToggleAlarm(event, alarm, next)}
                  label={`Alarm for ${event.title}`}
                />
              </View>
            ))}

            {/* DND note + honest limit */}
            <View
              style={{
                backgroundColor: colors.amberSoft,
                borderRadius: 18,
                paddingVertical: 10,
                paddingHorizontal: 16,
                alignItems: 'center',
              }}
            >
              <Text style={{ fontSize: 12, color: colors.navy, textAlign: 'center' }}>
                All alarms ring on Silent &amp; Do Not Disturb
              </Text>
            </View>
            <Text style={{ fontSize: 12, color: colors.muted, textAlign: 'center', marginTop: 8 }}>
              In-app alarm — not the system Clock. Add to Clock on Android for a backup.
            </Text>
          </>
        )}

        {tab === 'calendar' && (
          <>
            <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 24, marginBottom: 12 }}>
              <Pressable
                onPress={() => shiftMonth(-1)}
                accessibilityLabel="Previous month"
                accessibilityRole="button"
                style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
              >
                <Text style={{ fontSize: 20, fontWeight: '600', color: colors.navy }}>‹</Text>
              </Pressable>
              <Text style={{ flex: 1, textAlign: 'center', fontSize: 18, fontWeight: '700', color: colors.ink }}>
                {monthLabel}
              </Text>
              <Pressable
                onPress={goToday}
                accessibilityLabel="Go to today"
                accessibilityRole="button"
                style={{ height: 44, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' }}
              >
                <Text style={{ fontSize: 13, fontWeight: '600', color: colors.navy }}>Today</Text>
              </Pressable>
              <Pressable
                onPress={() => shiftMonth(1)}
                accessibilityLabel="Next month"
                accessibilityRole="button"
                style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
              >
                <Text style={{ fontSize: 20, fontWeight: '600', color: colors.navy }}>›</Text>
              </Pressable>
            </View>
            <View
              style={{
                backgroundColor: colors.card,
                borderRadius: radius.lg,
                borderWidth: 1,
                borderColor: colors.border,
                padding: 16,
                ...shadow,
              }}
            >
              <View style={{ flexDirection: 'row', marginBottom: 8 }}>
                {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                  <Text key={d} style={{ flex: 1, textAlign: 'center', fontSize: 11, fontWeight: '600', color: colors.muted }}>
                    {d}
                  </Text>
                ))}
              </View>
              {monthGridFor(monthCursor.year, monthCursor.month).map((week, wi) => (
                <View key={wi} style={{ flexDirection: 'row' }}>
                  {week.map((day, di) => {
                    const date = day ? toLocalIsoDate(new Date(monthCursor.year, monthCursor.month, day)) : null;
                    const selected = date === selectedDate;
                    const hasEvent = day !== null && monthEvents.has(day);
                    return (
                      <Pressable
                        key={di}
                        disabled={!date}
                        onPress={() => date && selectDate(date)}
                        style={{ flex: 1, alignItems: 'center', paddingVertical: 6 }}
                      >
                        {day !== null && (
                          <View
                            style={{
                              width: 36,
                              height: 36,
                              borderRadius: 18,
                              backgroundColor: selected ? colors.navy : 'transparent',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            <Text
                              style={{ fontSize: 14, fontWeight: '600', color: selected ? colors.white : colors.ink }}
                            >
                              {day}
                            </Text>
                          </View>
                        )}
                        {hasEvent && !selected && (
                          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.amber, marginTop: 2 }} />
                        )}
                        {hasEvent && selected && <View style={{ height: 8 }} />}
                      </Pressable>
                    );
                  })}
                </View>
              ))}
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', marginTop: 24, marginBottom: 12 }}>
              <Text style={{ fontSize: 18, fontWeight: '700', color: colors.ink }}>{dayHeading}</Text>
              <Text style={{ fontSize: 13, color: colors.muted, marginLeft: 8 }}>
                {dayEvents.length === 0 ? 'No events' : `${dayEvents.length} event${dayEvents.length > 1 ? 's' : ''}`}
              </Text>
            </View>
            {dayEvents.map((event, i) => (
              <EventCard
                key={event.id}
                event={event}
                accent={i % 2 === 0 ? 'navy' : 'amber'}
                onPress={() => onOpenEvent(event)}
              />
            ))}
            {dayEvents.length === 0 && (
              <Text style={{ fontSize: 14, color: colors.muted }}>Nothing scheduled for this day.</Text>
            )}
          </>
        )}

        {tab === 'more' && (
          <>
            <Text style={{ fontSize: 18, fontWeight: '700', color: colors.ink, marginTop: 24, marginBottom: 12 }}>
              More
            </Text>
            <View
              style={{
                backgroundColor: colors.card,
                borderRadius: radius.lg,
                borderWidth: 1,
                borderColor: colors.border,
                padding: 16,
                ...shadow,
              }}
            >
              <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>Schedule Alarm</Text>
              <Text style={{ fontSize: 13, color: colors.muted, marginTop: 6, lineHeight: 19 }}>
                Your schedules live only on this phone. No account, no sync, works offline.
              </Text>
              <Text style={{ fontSize: 13, color: colors.muted, marginTop: 6, lineHeight: 19 }}>
                Alarms ring on Silent &amp; Do Not Disturb, but they need the phone on — they can&apos;t ring when it
                is off.
              </Text>
            </View>
            <Pressable
              onPress={() => void handleCheckPermissions()}
              style={{
                backgroundColor: colors.card,
                borderRadius: radius.lg,
                borderWidth: 1,
                borderColor: colors.border,
                padding: 16,
                marginTop: 12,
                ...shadow,
              }}
            >
              <Text style={{ fontSize: 15, fontWeight: '600', color: colors.navy }}>Check alarm permissions</Text>
              <Text style={{ fontSize: 13, color: colors.muted, marginTop: 4 }}>
                Makes sure alarms can ring on Silent &amp; Do Not Disturb.
              </Text>
              {permissionResult !== null && (
                <Text style={{ fontSize: 13, color: colors.muted, marginTop: 4 }}>
                  {permissionResult ? 'Allowed' : 'Denied — open Settings to allow notifications'}
                </Text>
              )}
            </Pressable>
          </>
        )}
      </ScrollView>
      <BottomNav active={tab} onNavigate={setTab} onAdd={onAdd} />
    </View>
  );
}
