// Alarm time math: event start minus each enabled alarm's offset.
// An offset can push the alarm onto the previous day — handled by
// plain Date arithmetic on the local start time.
//
// Recurring events expand into one occurrence per repeat weekday inside
// a bounded horizon (default 28 days: iOS caps an app at 64 pending
// local notifications, and the schedule is re-planned at every startup
// / foreground, so a 28-day window stays under the cap). Only
// occurrences with `at > now` are returned, so the list is future-only.

import type { AlarmSetting, ScheduleEvent } from './types';
import { MS_PER_MINUTE } from './constants';
import { addDaysIso, toLocalIsoDate } from './dates';
import { formatDateLong, formatTime12h } from './parseSchedule';

export { alarmLabel } from './types';

/** Default expansion window, in days from `now`. */
const DEFAULT_HORIZON_DAYS = 28;

/**
 * Forward scan for the next ring time of a repeating event, in days.
 * A repeat weekday recurs within 7 days, but when the occurrence on
 * the 7th day already passed its ring time, the same weekday recurs
 * at day 7 — so the scan covers one weekly cycle plus one day.
 */
const REPEAT_SCAN_DAYS = 8;

function eventStart(event: ScheduleEvent): Date {
  const [year, month, day] = event.date.split('-').map(Number);
  const [hour, minute] = event.startTime.split(':').map(Number);
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

/** Start of the occurrence of `event` on the given local ISO date. */
function occurrenceStart(event: ScheduleEvent, dateIso: string): Date {
  const [year, month, day] = dateIso.split('-').map(Number);
  const [hour, minute] = event.startTime.split(':').map(Number);
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

/** JS `getDay()` number (Sunday = 0) for a local `YYYY-MM-DD` date. */
function weekdayOf(dateIso: string): number {
  const [year, month, day] = dateIso.split('-').map(Number);
  return new Date(year, month - 1, day).getDay();
}

/**
 * True when the event occurs on `dateIso`. A non-repeating event occurs
 * only on its own date. A repeating event occurs on a repeat weekday
 * on/after its date — so when the start date itself is not a repeat
 * weekday, the event does not occur on that date; its first occurrence
 * is the next matching weekday. A date before the event date never
 * counts, even when its weekday repeats.
 */
export function occursOn(event: ScheduleEvent, dateIso: string): boolean {
  if (dateIso < event.date) return false;
  if (event.repeatWeekdays.length === 0) return dateIso === event.date;
  return event.repeatWeekdays.includes(weekdayOf(dateIso));
}

/**
 * One entry per enabled alarm per occurrence, sorted earliest first.
 * The `at` Date may fall on the previous day when the offset is larger
 * than the time from midnight to the event start.
 *
 * Non-repeating events return exactly their single occurrence.
 * Repeating events expand per repeat weekday from the event's start
 * date forward, up to `horizonDays` from `now`; when the start date
 * itself is not a repeat weekday, the first occurrence is the next
 * matching weekday (never the start date). Only occurrences with
 * `at > now` are returned.
 */
export function computeAlarmTimes(
  event: ScheduleEvent,
  now: Date = new Date(),
  horizonDays: number = DEFAULT_HORIZON_DAYS,
): { alarm: AlarmSetting; at: Date }[] {
  const enabled = event.alarms.filter((alarm) => alarm.enabled);
  const times: { alarm: AlarmSetting; at: Date }[] = [];

  const pushForStart = (start: Date): void => {
    for (const alarm of enabled) {
      const at = new Date(start.getTime() - alarm.offsetMinutes * MS_PER_MINUTE);
      if (at.getTime() > now.getTime()) times.push({ alarm, at });
    }
  };

  if (event.repeatWeekdays.length === 0) {
    pushForStart(eventStart(event));
  } else {
    const todayIso = toLocalIsoDate(now);
    const lastIso = addDaysIso(todayIso, horizonDays);
    // Occurrences start at the event date, or today when the event
    // started in the past — an earlier occurrence's alarm is always
    // before `now` and would be filtered out anyway.
    const firstIso = event.date > todayIso ? event.date : todayIso;
    for (let iso = firstIso; iso <= lastIso; iso = addDaysIso(iso, 1)) {
      if (event.repeatWeekdays.includes(weekdayOf(iso))) {
        pushForStart(occurrenceStart(event, iso));
      }
    }
  }

  return times.sort((a, b) => a.at.getTime() - b.at.getTime());
}

/**
 * The first ring time after `now` for any enabled alarm, with no
 * horizon cap. A non-repeating event has only its single occurrence
 * (start minus each enabled offset); a repeating event is scanned
 * forward from `max(event.date, today)` for at most one weekly cycle
 * plus one day (see `REPEAT_SCAN_DAYS`). Returns null when no enabled
 * alarm has a ring time after `now`.
 */
function firstFutureRingTime(
  event: ScheduleEvent,
  now: Date,
): { alarm: AlarmSetting; at: Date } | null {
  const enabled = event.alarms.filter((alarm) => alarm.enabled);
  if (enabled.length === 0) return null;
  const ringTimes: { alarm: AlarmSetting; at: Date }[] = [];
  const pushForStart = (start: Date): void => {
    for (const alarm of enabled) {
      const at = new Date(start.getTime() - alarm.offsetMinutes * MS_PER_MINUTE);
      if (at.getTime() > now.getTime()) ringTimes.push({ alarm, at });
    }
  };
  if (event.repeatWeekdays.length === 0) {
    pushForStart(eventStart(event));
  } else {
    const todayIso = toLocalIsoDate(now);
    const firstIso = event.date > todayIso ? event.date : todayIso;
    for (let i = 0; i < REPEAT_SCAN_DAYS; i++) {
      const iso = addDaysIso(firstIso, i);
      if (event.repeatWeekdays.includes(weekdayOf(iso))) {
        pushForStart(occurrenceStart(event, iso));
      }
    }
  }
  if (ringTimes.length === 0) return null;
  ringTimes.sort((a, b) => a.at.getTime() - b.at.getTime());
  return ringTimes[0];
}

/**
 * True when some enabled alarm has a ring time after `now` — i.e. the
 * event will ring again. A non-repeating event is checked on its single
 * occurrence; a repeating event is scanned forward at most one weekly
 * cycle plus one day. False when no alarm is enabled.
 */
export function hasFutureOccurrence(event: ScheduleEvent, now: Date = new Date()): boolean {
  return firstFutureRingTime(event, now) !== null;
}

/**
 * True exactly when the event has at least one enabled alarm AND no
 * future ring time ever — i.e. every enabled alarm's time already
 * passed and none will recur. "Past" means no future ring time ever,
 * not merely none inside the 28-day horizon: a far-future repeating
 * event is NOT past, and an event with all alarms disabled is NOT
 * past (it is off, not late).
 */
export function isPastEvent(event: ScheduleEvent, now: Date = new Date()): boolean {
  const hasEnabledAlarm = event.alarms.some((alarm) => alarm.enabled);
  return hasEnabledAlarm && !hasFutureOccurrence(event, now);
}

/**
 * The first future ring time for an event, or null when nothing will
 * ring (S43/D4): callers that only need the next alarm must not
 * expand the full 28-day window to read `[0]` — this scans forward
 * at most one weekly cycle plus one day instead, with no horizon cap,
 * so a far-future repeating event reports its true next ring time.
 */
export function firstFutureAlarmTime(
  event: ScheduleEvent,
  now: Date = new Date(),
): { alarm: AlarmSetting; at: Date } | null {
  return firstFutureRingTime(event, now);
}

/**
 * What the Home chip should say about an event (W6/D2): a future
 * ring time, a past ON event ("passed" — never "No alarm set"), or
 * no alarm at all (every alarm disabled / none configured).
 */
export function eventAlarmChip(
  event: ScheduleEvent,
  now: Date = new Date(),
): { kind: 'future'; alarm: AlarmSetting; at: Date } | { kind: 'passed' } | { kind: 'none' } {
  const first = firstFutureAlarmTime(event, now);
  if (first) return { kind: 'future', alarm: first.alarm, at: first.at };
  if (event.alarms.some((alarm) => alarm.enabled)) return { kind: 'passed' };
  return { kind: 'none' };
}

/**
 * Ring-time display (S19/D2): the clock time on its own when the ring
 * falls on the occurrence day, plus the date ("10:00 PM · Fri, Dec 11,
 * 2026") when the offset pushes the ring onto a different day.
 */
export function alarmTimeDisplay(at: Date, occurrenceDateIso: string): string {
  const time = formatTime12h(
    `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`,
  );
  if (toLocalIsoDate(at) === occurrenceDateIso) return time;
  return `${time} · ${formatDateLong(toLocalIsoDate(at))}`;
}

/**
 * Ring-time display from a ring time + the alarm's offset: the
 * occurrence day is the ring day plus the offset, so a ring before
 * midnight for a morning event shows its previous-evening date.
 */
export function ringTimeDisplay(at: Date, offsetMinutes: number): string {
  const occurrence = new Date(at.getTime() + offsetMinutes * MS_PER_MINUTE);
  return alarmTimeDisplay(at, toLocalIsoDate(occurrence));
}

/**
 * Upcoming-alarms rows for Home (W8/W57/D4): every future ring time
 * across all events, earliest first, capped at `limit`. Each row
 * carries a key combining the alarm id with its occurrence date, so
 * the same alarm ringing on two days never shares a React key.
 */
export function computeUpcoming(
  events: ScheduleEvent[],
  now: Date = new Date(),
  limit: number = 4,
): { event: ScheduleEvent; alarm: AlarmSetting; at: Date; key: string }[] {
  const rows: { event: ScheduleEvent; alarm: AlarmSetting; at: Date; key: string }[] = [];
  for (const event of events) {
    for (const { alarm, at } of computeAlarmTimes(event, now)) {
      rows.push({ event, alarm, at, key: `${alarm.id}:${toLocalIsoDate(at)}` });
    }
  }
  return rows.sort((a, b) => a.at.getTime() - b.at.getTime()).slice(0, limit);
}

/**
 * True when the event's start is still in the future (R5-C6/S27).
 * An event can have a future start yet be `isPastEvent` — every ring
 * time already passed — and such an event saves as a record (alarms
 * off) instead of being refused outright.
 */
export function isEventStartFuture(event: ScheduleEvent, now: Date = new Date()): boolean {
  return eventStart(event).getTime() > now.getTime();
}

/**
 * Alarm-level past check (R5-C5/S5): true when THIS alarm has no
 * future ring time — the gate for toggling one alarm ON. An event
 * with one past and one future alarm time refuses the past toggle
 * while allowing the future one; the event-level `isPastEvent` above
 * cannot tell them apart. The probe forces the alarm enabled, so a
 * currently-disabled alarm is judged on its ring time, not its state.
 */
export function isAlarmTimePast(event: ScheduleEvent, alarm: AlarmSetting, now: Date = new Date()): boolean {
  return !hasFutureOccurrence({ ...event, alarms: [{ ...alarm, enabled: true }] }, now);
}
