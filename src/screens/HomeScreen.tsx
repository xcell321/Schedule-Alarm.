import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Animated, AppState, Platform, Pressable, SafeAreaView, ScrollView, Text, View } from 'react-native';
import * as Linking from 'expo-linking';
import type { AlarmSetting, ScheduleEvent } from '../lib/types';
import type { ScheduleOutcome } from '../lib/notifications';
import { formatDateLong, formatTime12h } from '../lib/parseSchedule';
import { loadLastOutcome, loadPersistedFailureLog, type FailureRecord, type PersistedOutcome } from '../lib/outcomeLog';
import { isHorizonExpiring } from '../lib/horizon';
import { useReduceMotion } from '../lib/reducedMotion';
import { computeUpcoming, occursOn, ringTimeDisplay } from '../lib/alarmTimes';
import { addDaysIso, monthGridFor, toLocalIsoDate, weekDates } from '../lib/dates';
import BottomNav, { type NavTab } from '../components/BottomNav';
import EventCard from '../components/EventCard';
import Logo from '../components/Logo';
import SchedulingStatusBanner from '../components/SchedulingStatusBanner';
import ScreenTransition from '../components/ScreenTransition';
import Toggle from '../components/Toggle';
import { colors, radius, shadow, spacing } from '../theme';
import { greetingForNow } from '../lib/greeting';

// Monday-first weekday labels for the week strip (weekDates is Monday-first).
const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/**
 * R7-W18 (D8): one list item's entrance — fade + small slide, 250 ms,
 * delayed 40 ms per index, total added delay capped at 300 ms. Home
 * event cards only; the week strip, month grid, and alarm rows are
 * out of scope.
 */
function StaggeredItem({ index, children }: { index: number; children: ReactNode }) {
  const opacity = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(8)).current;
  const reduceMotion = useReduceMotion();
  useEffect(() => {
    if (reduceMotion) {
      // R8 W8: no animation — final values, children render directly.
      opacity.setValue(1);
      translateY.setValue(0);
      return;
    }
    const delay = Math.min(index * 40, 300);
    Animated.parallel([
      Animated.timing(opacity, { toValue: 1, duration: 250, delay, useNativeDriver: true }),
      Animated.timing(translateY, { toValue: 0, duration: 250, delay, useNativeDriver: true }),
    ]).start();
  }, [index, reduceMotion, opacity, translateY]);
  if (reduceMotion) return <>{children}</>;
  return <Animated.View style={{ opacity, transform: [{ translateY }] }}>{children}</Animated.View>;
}

type Props = {
  events: ScheduleEvent[];
  onOpenEvent: (event: ScheduleEvent) => void;
  onAdd: () => void;
  onToggleAlarm: (event: ScheduleEvent, alarm: AlarmSetting, next: boolean) => Promise<void>;
  onRequestPermissions: () => Promise<boolean | undefined>;
  /** Latest scheduling outcome; the status banner renders from it (C5/S25). */
  scheduleOutcome?: ScheduleOutcome | null;
  /** Corrupt stored rows dropped by the last load; Task 13 renders the notice from it. */
  droppedCount?: number;
  /** R8 W2 (D2): true when a storage save failed or the write queue
   * stalled — the banner below tells the user to restart and retry. */
  writeStalled?: boolean;
  /** R8 W5: timestamp of the last successful re-plan, fresh from App
   * state — the horizon warning reads this first; the persisted
   * outcome below is only the fallback. */
  lastReconciledAt?: string | null;
};

export default function HomeScreen({ events, onOpenEvent, onAdd, onToggleAlarm, onRequestPermissions, scheduleOutcome, droppedCount, writeStalled, lastReconciledAt }: Props) {
  const [tab, setTab] = useState<NavTab>('home');
  const [selectedDate, setSelectedDate] = useState(() => toLocalIsoDate(new Date()));
  const [weekAnchor, setWeekAnchor] = useState(() => weekDates(toLocalIsoDate(new Date()))[0]);
  const [monthCursor, setMonthCursor] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  // Result of the last "Check alarm permissions" tap; null until checked.
  const [permissionResult, setPermissionResult] = useState<boolean | null>(null);
  /** R7-W20 (D4): persisted scheduling-failure ring, read on mount and
   * on foreground — the in-memory ring alone died with the process. */
  const [failureHistory, setFailureHistory] = useState<FailureRecord[]>([]);
  /** R7-W19 code-only half: the last persisted scheduling outcome,
   * whose timestamp is the last re-plan — the horizon runs out 28
   * days after it. Read on mount and on foreground, with the history. */
  const [lastOutcome, setLastOutcome] = useState<PersistedOutcome | null>(null);
  useEffect(() => {
    let cancelled = false;
    const loadHistory = async () => {
      const records = await loadPersistedFailureLog();
      if (!cancelled) setFailureHistory(records);
      const outcome = await loadLastOutcome();
      if (!cancelled) setLastOutcome(outcome);
    };
    void loadHistory();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void loadHistory();
    });
    return () => {
      cancelled = true;
      sub.remove();
    };
  }, []);
  /** Clock tick (W8): "Upcoming alarms" recomputes as time passes,
   * not only when the events change — a row leaves once its ring time
   * is past. Refreshed every 30s and on foreground. */
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') setNow(new Date());
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, []);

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

  const upcoming = useMemo(() => computeUpcoming(events, now), [events, now]);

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

  /** R7-W19 code-only half: true when the last successful re-plan is
   * within 3 days of its 28-day horizon running out (or already past
   * it) — computed from the fresh re-plan time App passes down,
   * falling back to the persisted outcome's timestamp when App has
   * not yet reported a re-plan this session. A fresh reconcile on
   * open moves the horizon out and clears this. */
  const horizonExpiring = useMemo(
    () => isHorizonExpiring(lastReconciledAt ?? lastOutcome?.lastSuccessfulReplanAt ?? null, now),
    [lastReconciledAt, lastOutcome, now],
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 120 }}>
        {/* header */}
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Logo size={36} />
          <View style={{ marginLeft: 12, flex: 1 }}>
            <Text style={{ fontSize: 14, color: colors.muted }}>{greetingForNow()},</Text>
            <Text style={{ fontSize: 30, fontWeight: '700', color: colors.ink }} maxFontSizeMultiplier={1.3}>Edsiel</Text>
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

        {/* scheduling-status banner (B3/C5): one shared banner, above the
        tabs so every Home tab sees it — and truthful about partial
        failures, not only when the alarm is not set. */}
        <SchedulingStatusBanner outcome={scheduleOutcome ?? null} />

        {/* R8 W2 (D2): write-queue stall banner — above the tabs so every
        Home tab sees it, same placement as the scheduling banner. Exact
        copy is locked by the round-8 fix plan. */}
        {writeStalled === true && (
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
            <Text style={{ fontSize: 13, fontWeight: '700', color: colors.navy, textAlign: 'center' }}>
              Couldn't save your schedules
            </Text>
            <Text style={{ fontSize: 13, color: colors.navy, textAlign: 'center' }}>
              The save queue stalled. Restart the app and try saving again.
            </Text>
          </View>
        )}

        {/* dropped-corrupt-row notice (B4): one line, once per launch —
        above the day list so it cannot fall below the fold (S17). */}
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
            <Text style={{ fontSize: 13, color: colors.navy, textAlign: 'center' }}>
              {droppedCount === 1
                ? '1 damaged event was removed.'
                : `${droppedCount} damaged events were removed.`}
            </Text>
          </View>
        )}

        {/* R8 W7 (D7): the tab branches run the shared screen transition,
        keyed by tab — every Home → Calendar → More switch replays the
        fade + small slide; reduced motion is handled inside
        ScreenTransition (R8 W8). The header and banners above stay
        outside so they do not re-animate on a tab switch. */}
        <ScreenTransition screenKey={tab}>
          {tab === 'home' && (
          <>
            {/* R7-W19 code-only half: non-blocking horizon warning — the
            scheduled alarms only reach 28 days past the last re-plan. */}
            {horizonExpiring && (
              <View
                accessibilityRole="alert"
                style={{
                  backgroundColor: colors.amberSoft,
                  borderRadius: 18,
                  paddingVertical: 10,
                  paddingHorizontal: 16,
                  alignItems: 'center',
                  marginTop: 12,
                }}
              >
                <Text style={{ fontSize: 13, color: colors.navy, textAlign: 'center' }}>
                  Open the app soon — your alarms only reach 28 days ahead.
                </Text>
              </View>
            )}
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
                    accessibilityLabel={formatDateLong(date)}
                    accessibilityRole="button"
                    onPress={() => selectDate(date)}
                    style={{
                      width: 44,
                      minHeight: 58,
                      borderRadius: radius.sm,
                      backgroundColor: selected ? colors.navy : colors.white,
                      borderWidth: selected ? 0 : 1,
                      borderColor: colors.line,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Text style={{ fontSize: 13, fontWeight: '500', color: selected ? colors.white : colors.muted }}>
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
                <Pressable
                  onPress={onAdd}
                  accessibilityRole="button"
                  accessibilityLabel="Add event"
                  style={({ pressed }) => ({ marginTop: 12, alignItems: 'center', opacity: pressed ? 0.7 : 1 })}
                >
                  <Text style={{ fontSize: 14, fontWeight: '600', color: colors.navy }}>+ Add event</Text>
                </Pressable>
              </View>
            ) : (
              dayEvents.map((event, i) => (
                <StaggeredItem key={event.id} index={i}>
                  <EventCard
                    event={event}
                    accent={i % 2 === 0 ? 'navy' : 'amber'}
                    onPress={() => onOpenEvent(event)}
                  />
                </StaggeredItem>
              ))
            )}

            {/* upcoming alarms — the header hides with an empty list (W45) */}
            {upcoming.length > 0 && (
              <>
                <Text style={{ fontSize: 18, fontWeight: '700', color: colors.ink, marginTop: 16, marginBottom: 12 }}>
                  Upcoming alarms
                </Text>
                {upcoming.map(({ event, alarm, at, key }) => (
                  <View
                    key={key}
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
                        {ringTimeDisplay(at, alarm.offsetMinutes)}
                      </Text>
                      <Text style={{ fontSize: 13, color: colors.muted, marginTop: 2 }} numberOfLines={1} maxFontSizeMultiplier={1.5}>{event.title}</Text>
                    </View>
                    <Toggle
                      value={alarm.enabled}
                      onChange={(next) => void onToggleAlarm(event, alarm, next)}
                      label={`Alarm for ${event.title}`}
                    />
                  </View>
                ))}
              </>
            )}

            {/* R7-W20 (D4): alarm history — the persisted failure ring,
            latest first; no new screen, one section on Home. */}
            <Text style={{ fontSize: 18, fontWeight: '700', color: colors.ink, marginTop: 16, marginBottom: 12 }}>
              Alarm history
            </Text>
            {failureHistory.length === 0 ? (
              <View
                style={{
                  backgroundColor: colors.card,
                  borderRadius: radius.md,
                  borderWidth: 1,
                  borderColor: colors.border,
                  padding: 16,
                  marginBottom: 12,
                  ...shadow,
                }}
              >
                <Text style={{ fontSize: 14, color: colors.muted }}>No failed alarms recorded</Text>
              </View>
            ) : (
              [...failureHistory].reverse().map((record, i) => (
                <View
                  key={`${record.at}-${i}`}
                  style={{
                    backgroundColor: colors.card,
                    borderRadius: radius.md,
                    borderWidth: 1,
                    borderColor: colors.border,
                    padding: 16,
                    marginBottom: 12,
                    ...shadow,
                  }}
                >
                  <Text style={{ fontSize: 14, fontWeight: '600', color: colors.ink }}>
                    {formatDateLong(record.at.slice(0, 10))} · {formatTime12h(record.at.slice(11, 16))}
                  </Text>
                  <Text style={{ fontSize: 13, color: colors.muted, marginTop: 2 }}>{record.reason}</Text>
                </View>
              ))
            )}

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
              <Text style={{ fontSize: 13, color: colors.navy, textAlign: 'center' }}>
                Alarms are best-effort — Do Not Disturb may silence them
              </Text>
            </View>
            {Platform.OS === 'android' && (
              <Text style={{ fontSize: 13, color: colors.muted, textAlign: 'center', marginTop: 8 }}>
                In-app alarm — not the system Clock. Add to Clock on Android for a backup.
              </Text>
            )}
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
                  <Text key={d} style={{ flex: 1, textAlign: 'center', fontSize: 13, fontWeight: '600', color: colors.muted }}>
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
                        accessibilityLabel={date ? formatDateLong(date) : undefined}
                        accessibilityRole="button"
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
                        {hasEvent && (
                          <View
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: 3,
                              // W34: the darker amber dot (5.02:1 on white);
                              // on the selected navy day the dot is white
                              // and is kept, never replaced by a spacer.
                              backgroundColor: selected ? colors.white : colors.amberDark,
                              marginTop: 2,
                            }}
                          />
                        )}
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
              <Pressable
                onPress={onAdd}
                accessibilityRole="button"
                accessibilityLabel="Add event"
                style={({ pressed }) => ({ marginTop: 4, opacity: pressed ? 0.7 : 1 })}
              >
                <Text style={{ fontSize: 14, fontWeight: '600', color: colors.navy }}>
                  Nothing scheduled for this day. + Add event
                </Text>
              </Pressable>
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
                Alarms are best-effort and may be delayed or silenced by Do Not Disturb or battery saving — and
                they need the phone on, they can&apos;t ring when it is off.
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
                Makes sure alarms can ring — check notification permission.
              </Text>
              {permissionResult !== null && (
                <Text style={{ fontSize: 13, color: colors.muted, marginTop: 4 }}>
                  {permissionResult ? 'Allowed' : 'Denied — open Settings to allow notifications'}
                </Text>
              )}
            </Pressable>
            {/* W49: a denied permission cannot be re-asked in-app — this
            is the way back to Settings. A sibling Pressable, never
            nested inside the check card above. */}
            {permissionResult === false && (
              <Pressable
                onPress={() => void Linking.openSettings()}
                accessibilityRole="button"
                accessibilityLabel="Open Settings to allow notifications"
                style={({ pressed }) => ({
                  backgroundColor: colors.card,
                  borderRadius: radius.lg,
                  borderWidth: 1,
                  borderColor: colors.border,
                  padding: 16,
                  marginTop: 12,
                  opacity: pressed ? 0.85 : 1,
                  ...shadow,
                })}
              >
                <Text style={{ fontSize: 15, fontWeight: '600', color: colors.navy }}>Open Settings</Text>
                <Text style={{ fontSize: 13, color: colors.muted, marginTop: 4 }}>
                  Notifications are denied — allow them in Settings so alarms can ring.
                </Text>
              </Pressable>
            )}
          </>
        )}
        </ScreenTransition>
      </ScrollView>
      <BottomNav active={tab} onNavigate={setTab} onAdd={onAdd} />
    </SafeAreaView>
  );
}
