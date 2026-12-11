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
import { addDaysIso, toLocalIsoDate } from './dates';

export { alarmLabel } from './types';

/** Default expansion window, in days from `now`. */
const DEFAULT_HORIZON_DAYS = 28;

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
      const at = new Date(start.getTime() - alarm.offsetMinutes * 60_000);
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
 * True exactly when the event has at least one enabled alarm AND
 * nothing will ring inside the horizon — i.e. every enabled alarm's
 * time is already past. A repeating event whose date is past but whose
 * next occurrence is in the future is NOT past, and an event with all
 * alarms disabled is NOT past (it is off, not late).
 */
export function isPastEvent(event: ScheduleEvent, now: Date = new Date()): boolean {
  const hasEnabledAlarm = event.alarms.some((alarm) => alarm.enabled);
  return hasEnabledAlarm && computeAlarmTimes(event, now).length === 0;
}
