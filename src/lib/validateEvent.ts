// Pure event validation (B4): bad dates/times are rejected at the boundary
// instead of rolling over silently in `new Date(...)` or crashing later.
// No repairs are ever guessed — an invalid stored row is dropped by the
// caller (see `validateStoredEvent`).

import type { AlarmSetting, ScheduleEvent } from './types';
import { RINGTONES } from './types';
import { addDaysIso, toLocalIsoDate } from './dates';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^\d{2}:\d{2}$/;
const MAX_HOUR = 23;
const MAX_MINUTE = 59;
const MIN_WEEKDAY = 0;
const MAX_WEEKDAY = 6;
const MINUTES_PER_HOUR = 60;
/** Largest alarm offset: one day before the event start (S36). */
export const MAX_OFFSET_MINUTES = 24 * MINUTES_PER_HOUR;
/** Largest snooze: two hours (S36/S41). */
export const MAX_SNOOZE_MINUTES = 120;
/** Longest title / location the forms accept (S37). */
const MAX_TITLE_LENGTH = 100;
const MAX_LOCATION_LENGTH = 100;

/** Strict `YYYY-MM-DD` and a real calendar date (no silent rollover). */
export function isValidDateString(s: string): boolean {
  if (!DATE_PATTERN.test(s)) return false;
  const [year, month, day] = s.split('-').map(Number);
  // `setFullYear` (not the `new Date(y, …)` constructor) so years 0–99
  // are not remapped to 1900–1999 before the components are compared back.
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(0, 0, 0, 0);
  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
  );
}

/** Strict `HH:MM`, hours 00–23, minutes 00–59. */
export function isValidTimeString(s: string): boolean {
  if (!TIME_PATTERN.test(s)) return false;
  const [hour, minute] = s.split(':').map(Number);
  return hour >= 0 && hour <= MAX_HOUR && minute >= 0 && minute <= MAX_MINUTE;
}

/** Minutes since midnight for a valid `HH:MM` string. */
function minutesOf(time: string): number {
  const [hour, minute] = time.split(':').map(Number);
  return hour * MINUTES_PER_HOUR + minute;
}

/**
 * True when `endTime` wraps past midnight to the day after `date`
 * (R6 W8): derived from the edited times on every save, never carried
 * from the original event. Strictly less — equal times are NOT a wrap;
 * the validator still refuses them as a zero-length event.
 */
export function deriveEndTimeNextDay(startTime: string, endTime: string): boolean {
  return minutesOf(endTime) < minutesOf(startTime);
}

/** Longest event that needs no warning: 12 hours (R7 W5). */
export const MAX_REASONABLE_DURATION_MINUTES = 12 * 60;

/**
 * Non-blocking duration sanity warning (R7 W5): an event whose wrapped
 * duration exceeds 12 hours is almost certainly a mistyped start or
 * end time — e.g. a 23:30–00:30 night class edited to start 08:00
 * becomes a 16.5 h stretch. Returns the warning copy, or `null` when
 * the duration is reasonable. Warns only — it never blocks a save.
 */
export function durationWarning(
  startTime: string,
  endTime: string,
  endTimeNextDay: boolean,
): string | null {
  const durationMinutes =
    minutesOf(endTime) + (endTimeNextDay ? 24 * MINUTES_PER_HOUR : 0) - minutesOf(startTime);
  if (durationMinutes > MAX_REASONABLE_DURATION_MINUTES) {
    return 'This event is over 12 hours long — check the start and end times.';
  }
  return null;
}

/** Weekday (0 = Sunday) of a `YYYY-MM-DD` date. */
function weekdayOf(dateIso: string): number {
  const [year, month, day] = dateIso.split('-').map(Number);
  return new Date(year, month - 1, day).getDay();
}

/** The `date + startTime` instant of one occurrence date. */
function occurrenceStart(dateIso: string, startTime: string): Date {
  const [year, month, day] = dateIso.split('-').map(Number);
  const [hour, minute] = startTime.split(':').map(Number);
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

/**
 * True when the event has at least one occurrence whose start is still
 * in the future (R6 W1): a repeating event whose start time today
 * already passed is NOT past while a later repeat day is still ahead.
 * Scans occurrence dates from `max(event.date, today)` forward 8 days
 * (today..today+7) — a repeat weekday recurs within 7 days, but when
 * today's occurrence already passed it recurs at today+7, which the
 * 8th scanned day covers. A non-repeating event has only its own date
 * as an occurrence.
 */
export function hasFutureOccurrence(
  input: { date: string; startTime: string; repeatWeekdays?: number[] },
  now?: Date,
): boolean {
  const reference = now ?? new Date();
  const repeating = input.repeatWeekdays !== undefined && input.repeatWeekdays.length > 0;
  if (!repeating) {
    return occurrenceStart(input.date, input.startTime).getTime() > reference.getTime();
  }
  const todayIso = toLocalIsoDate(reference);
  const firstIso = input.date > todayIso ? input.date : todayIso;
  for (let i = 0; i < 8; i++) {
    const candidate = addDaysIso(firstIso, i);
    if (!input.repeatWeekdays!.includes(weekdayOf(candidate))) continue;
    if (occurrenceStart(candidate, input.startTime).getTime() > reference.getTime()) return true;
  }
  return false;
}

/** The date/time fields of an event — the parts a title-only edit
 * leaves untouched. */
export interface EventDateTime {
  date: string;
  startTime: string;
  endTime: string;
  endTimeNextDay?: boolean;
}

/** True when the date, start, end, and next-day flag are identical —
 * i.e. the edit changes no date/time, only the title, location, or
 * repeat days (S26: a title-only edit of a past event is allowed). */
export function isDateTimeUnchanged(original: EventDateTime, updated: EventDateTime): boolean {
  return (
    original.date === updated.date &&
    original.startTime === updated.startTime &&
    original.endTime === updated.endTime &&
    (original.endTimeNextDay ?? false) === (updated.endTimeNextDay ?? false)
  );
}

export function validateEventInput(
  input: {
    title: string;
    date: string;
    startTime: string;
    endTime: string;
    /** True when `endTime` falls on the day after `date` (late-night wrap). */
    endTimeNextDay?: boolean;
    /** Optional when the caller has them: location, repeat days, and
     * alarms are validated too (S37) — a form that holds them must not
     * pass a broken one through to the save. */
    location?: string;
    repeatWeekdays?: number[];
    alarms?: AlarmSetting[];
  },
  opts?: {
    /** Reference time for the past-date check; defaults to now. */
    now?: Date;
    /** The stored date/time being edited. When the input's date/time
     * match it, the past-date rule is skipped — a title-only edit of
     * a past event must not be refused (S26). */
    original?: EventDateTime;
  },
): string[] {
  const errors: string[] = [];
  if (input.title.trim() === '') errors.push('Title must not be blank.');
  if (input.title.trim().length > MAX_TITLE_LENGTH) {
    errors.push(`Title must be at most ${MAX_TITLE_LENGTH} characters.`);
  }
  if (input.location !== undefined && input.location.trim().length > MAX_LOCATION_LENGTH) {
    errors.push(`Location must be at most ${MAX_LOCATION_LENGTH} characters.`);
  }
  if (input.repeatWeekdays !== undefined) {
    const seen = new Set<number>();
    for (const day of input.repeatWeekdays) {
      if (
        typeof day !== 'number' ||
        !Number.isInteger(day) ||
        day < MIN_WEEKDAY ||
        day > MAX_WEEKDAY ||
        seen.has(day)
      ) {
        errors.push('Repeat days must be whole days from Sunday (0) to Saturday (6), without repeats.');
        break;
      }
      seen.add(day);
    }
  }
  if (input.alarms !== undefined) {
    for (const alarm of input.alarms) {
      if (!isValidAlarm(alarm)) {
        errors.push('Each alarm needs a valid offset, snooze, and ringtone.');
        break;
      }
    }
  }
  if (!isValidDateString(input.date)) {
    errors.push('Date must be a valid YYYY-MM-DD date.');
  }
  const startValid = isValidTimeString(input.startTime);
  if (!startValid) errors.push('Start time must be a valid HH:MM time.');
  const endValid = isValidTimeString(input.endTime);
  if (!endValid) errors.push('End time must be a valid HH:MM time.');
  if (startValid && endValid) {
    const endMinutes = minutesOf(input.endTime) + (input.endTimeNextDay ? 24 * MINUTES_PER_HOUR : 0);
    if (endMinutes <= minutesOf(input.startTime)) {
      errors.push('End time must be after start time.');
    }
  }
  // S26: a past start is a field error, flagged before submit — not
  // only a submit-time Alert. Skipped for an edit that leaves the
  // date/time untouched (title-only edit of a past event).
  if (isValidDateString(input.date) && startValid) {
    const dateTimeUnchanged = opts?.original ? isDateTimeUnchanged(opts.original, input) : false;
    if (!dateTimeUnchanged) {
      const now = opts?.now ?? new Date();
      // R6 W1: the event is past only when it has NO future occurrence
      // — a repeating event whose next repeat day is ahead is allowed
      // even when today's start time already passed.
      if (
        !hasFutureOccurrence(
          { date: input.date, startTime: input.startTime, repeatWeekdays: input.repeatWeekdays },
          now,
        )
      ) {
        errors.push('This event already passed — pick a future date or time.');
      }
    }
  }
  return errors;
}

/** Which form field an error message belongs to (D13/W46). */
export type EventField =
  | 'title'
  | 'date'
  | 'startTime'
  | 'endTime'
  | 'location'
  | 'repeatWeekdays'
  | 'alarms';

function fieldForError(message: string): EventField | null {
  if (message.startsWith('Title')) return 'title';
  if (message.startsWith('Date') || message.startsWith('This event already passed')) return 'date';
  if (message.startsWith('Start time')) return 'startTime';
  if (message.startsWith('End time')) return 'endTime';
  if (message.startsWith('Location')) return 'location';
  if (message.startsWith('Repeat days')) return 'repeatWeekdays';
  if (message.startsWith('Each alarm')) return 'alarms';
  return null;
}

/**
 * All validation errors at once, grouped by field (D13/W46): a draft
 * with two bad fields shows both errors inline, not one Alert and not
 * submit-time only. First error per field wins.
 */
export function fieldErrors(
  input: {
    title: string;
    date: string;
    startTime: string;
    endTime: string;
    endTimeNextDay?: boolean;
    location?: string;
    repeatWeekdays?: number[];
    alarms?: AlarmSetting[];
  },
  opts?: {
    now?: Date;
    original?: EventDateTime;
  },
): Partial<Record<EventField, string>> {
  const grouped: Partial<Record<EventField, string>> = {};
  for (const message of validateEventInput(input, opts)) {
    const field = fieldForError(message);
    if (field && !(field in grouped)) grouped[field] = message;
  }
  return grouped;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** True when the value matches the `AlarmSetting` type exactly — and
 * its numbers are in range (R5-E4/S36): an offset is 0–1440 minutes
 * (at most a day before the start, never negative or day-scale), a
 * snooze is 0–120 minutes (0 disables it), and the ringtone must be a
 * known `RINGTONES` id. Type-only checks used to let all three through. */
function isValidAlarm(value: unknown): value is AlarmSetting {
  return (
    isRecord(value) &&
    isString(value.id) &&
    isFiniteNumber(value.offsetMinutes) &&
    Number.isInteger(value.offsetMinutes) &&
    value.offsetMinutes >= 0 &&
    value.offsetMinutes <= MAX_OFFSET_MINUTES &&
    isString(value.label) &&
    typeof value.enabled === 'boolean' &&
    isString(value.ringtoneId) &&
    RINGTONES.some((tone) => tone.id === value.ringtoneId) &&
    isFiniteNumber(value.snoozeMinutes) &&
    Number.isInteger(value.snoozeMinutes) &&
    value.snoozeMinutes >= 0 &&
    value.snoozeMinutes <= MAX_SNOOZE_MINUTES
  );
}

/**
 * Full stored-row validation. Returns the row as a `ScheduleEvent` when
 * every field matches the type, or `null` when anything fails — the row
 * is dropped, never repaired by guessing. Optional fields (`sourceText`)
 * are not required, but must be a string when present.
 */
export function validateStoredEvent(raw: unknown): ScheduleEvent | null {
  if (!isRecord(raw)) return null;
  if (!isString(raw.id)) return null;
  if (!isString(raw.title) || raw.title.trim() === '') return null;
  if (!isString(raw.date) || !isValidDateString(raw.date)) return null;
  if (!isString(raw.startTime) || !isValidTimeString(raw.startTime)) return null;
  if (!isString(raw.endTime) || !isValidTimeString(raw.endTime)) return null;
  if (raw.endTimeNextDay !== undefined && typeof raw.endTimeNextDay !== 'boolean') return null;
  const endMinutes = minutesOf(raw.endTime) + (raw.endTimeNextDay === true ? 24 * MINUTES_PER_HOUR : 0);
  if (endMinutes <= minutesOf(raw.startTime)) return null;
  if (!isString(raw.location)) return null;
  if (
    !Array.isArray(raw.repeatWeekdays) ||
    !raw.repeatWeekdays.every(
      (day) =>
        typeof day === 'number' &&
        Number.isInteger(day) &&
        day >= MIN_WEEKDAY &&
        day <= MAX_WEEKDAY,
    )
  ) {
    return null;
  }
  if (!Array.isArray(raw.alarms) || !raw.alarms.every(isValidAlarm)) return null;
  if (raw.sourceText !== undefined && !isString(raw.sourceText)) return null;
  if (!isString(raw.createdAt)) return null;
  return raw as unknown as ScheduleEvent;
}
