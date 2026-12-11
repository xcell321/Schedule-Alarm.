// Pure event validation (B4): bad dates/times are rejected at the boundary
// instead of rolling over silently in `new Date(...)` or crashing later.
// No repairs are ever guessed — an invalid stored row is dropped by the
// caller (see `validateStoredEvent`).

import type { AlarmSetting, ScheduleEvent } from './types';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^\d{2}:\d{2}$/;
const MAX_HOUR = 23;
const MAX_MINUTE = 59;
const MIN_WEEKDAY = 0;
const MAX_WEEKDAY = 6;
const MINUTES_PER_HOUR = 60;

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

export function validateEventInput(input: {
  title: string;
  date: string;
  startTime: string;
  endTime: string;
}): string[] {
  const errors: string[] = [];
  if (input.title.trim() === '') errors.push('Title must not be blank.');
  if (!isValidDateString(input.date)) {
    errors.push('Date must be a valid YYYY-MM-DD date.');
  }
  const startValid = isValidTimeString(input.startTime);
  if (!startValid) errors.push('Start time must be a valid HH:MM time.');
  const endValid = isValidTimeString(input.endTime);
  if (!endValid) errors.push('End time must be a valid HH:MM time.');
  if (startValid && endValid && minutesOf(input.endTime) <= minutesOf(input.startTime)) {
    errors.push('End time must be after start time.');
  }
  return errors;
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

/** True when the value matches the `AlarmSetting` type exactly. */
function isValidAlarm(value: unknown): value is AlarmSetting {
  return (
    isRecord(value) &&
    isString(value.id) &&
    isFiniteNumber(value.offsetMinutes) &&
    isString(value.label) &&
    typeof value.enabled === 'boolean' &&
    isString(value.ringtoneId) &&
    isFiniteNumber(value.snoozeMinutes)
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
  if (minutesOf(raw.endTime) <= minutesOf(raw.startTime)) return null;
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
