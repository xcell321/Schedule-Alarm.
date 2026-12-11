import { useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import type { AlarmSetting, ScheduleEvent } from '../lib/types';
import { formatDateLong, formatTime12h } from '../lib/parseSchedule';
import { computeAlarmTimes } from '../lib/alarmTimes';
import BottomNav, { type NavTab } from '../components/BottomNav';
import EventCard from '../components/EventCard';
import Logo from '../components/Logo';
import Toggle from '../components/Toggle';
import { colors, hhmm, radius, shadow, spacing } from '../theme';

// The week Figma shows: Mon 7 – Sun 13, December 2026 (Fri 11 selected).
const WEEK: { label: string; date: string }[] = [
  { label: 'Mon', date: '2026-12-07' },
  { label: 'Tue', date: '2026-12-08' },
  { label: 'Wed', date: '2026-12-09' },
  { label: 'Thu', date: '2026-12-10' },
  { label: 'Fri', date: '2026-12-11' },
  { label: 'Sat', date: '2026-12-12' },
  { label: 'Sun', date: '2026-12-13' },
];

type Props = {
  events: ScheduleEvent[];
  onOpenEvent: (event: ScheduleEvent) => void;
  onAdd: () => void;
  onToggleAlarm: (event: ScheduleEvent, alarm: AlarmSetting) => void;
  onRequestPermissions: () => void;
};

export default function HomeScreen({ events, onOpenEvent, onAdd, onToggleAlarm, onRequestPermissions }: Props) {
  const [tab, setTab] = useState<NavTab>('home');
  const [selectedDate, setSelectedDate] = useState('2026-12-11');

  const dayEvents = useMemo(
    () => events.filter((e) => e.date === selectedDate).sort((a, b) => a.startTime.localeCompare(b.startTime)),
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
    const set = new Set(events.filter((e) => e.date.startsWith('2026-12')).map((e) => Number(e.date.slice(8, 10))));
    return set;
  }, [events]);

  const isToday = selectedDate === '2026-12-11';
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
            <Text style={{ fontSize: 13, fontWeight: '600', color: colors.muted, marginTop: 24 }}>
              December 2026
            </Text>
            {/* week strip */}
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 10 }}>
              {WEEK.map((d) => {
                const selected = d.date === selectedDate;
                return (
                  <Pressable
                    key={d.date}
                    onPress={() => setSelectedDate(d.date)}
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
                      {d.label}
                    </Text>
                    <Text
                      style={{ fontSize: 15, fontWeight: '600', color: selected ? colors.white : colors.ink, marginTop: 2 }}
                    >
                      {Number(d.date.slice(8, 10))}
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
                  onChange={() => onToggleAlarm(event, alarm)}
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
            <Text style={{ fontSize: 18, fontWeight: '700', color: colors.ink, marginTop: 24, marginBottom: 12 }}>
              December 2026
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
              <View style={{ flexDirection: 'row', marginBottom: 8 }}>
                {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                  <Text key={d} style={{ flex: 1, textAlign: 'center', fontSize: 11, fontWeight: '600', color: colors.muted }}>
                    {d}
                  </Text>
                ))}
              </View>
              {monthGrid().map((week, wi) => (
                <View key={wi} style={{ flexDirection: 'row' }}>
                  {week.map((day, di) => {
                    const date = day ? `2026-12-${String(day).padStart(2, '0')}` : null;
                    const selected = date === selectedDate;
                    const hasEvent = day !== null && monthEvents.has(day);
                    return (
                      <Pressable
                        key={di}
                        disabled={!date}
                        onPress={() => date && setSelectedDate(date)}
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
              onPress={onRequestPermissions}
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
            </Pressable>
          </>
        )}
      </ScrollView>
      <BottomNav active={tab} onNavigate={setTab} onAdd={onAdd} />
    </View>
  );
}

/** December 2026, Sunday-first grid. Dec 1 is a Tuesday, so 2 blank cells first. */
function monthGrid(): (number | null)[][] {
  const weeks: (number | null)[][] = [];
  let day = 1;
  // first week: Sun, Mon blank; Tue 1 ... Sat 5
  let week: (number | null)[] = [null, null];
  while (day <= 31) {
    week.push(day);
    day += 1;
    if (week.length === 7) {
      weeks.push(week);
      week = [];
    }
  }
  if (week.length > 0) {
    while (week.length < 7) week.push(null);
    weeks.push(week);
  }
  return weeks;
}
