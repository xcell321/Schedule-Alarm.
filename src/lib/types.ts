// Core types for the Schedule Alarm app (offline-first, no account, no sync).
// Palette: cream #FCFBF9, navy #0E3A5D, amber #E8A33D — no green anywhere.

export interface AlarmSetting {
  id: string;
  /** Minutes before the event start that this alarm rings. */
  offsetMinutes: number;
  /** Human label, e.g. "2 hours before". Derived from offsetMinutes. */
  label: string;
  enabled: boolean;
  /** Id of a ringtone in RINGTONES. */
  ringtoneId: string;
  /** Minutes to snooze for. 0 disables snooze for this alarm. */
  snoozeMinutes: number;
}

export interface ScheduleEvent {
  id: string;
  title: string;
  /** ISO date, "YYYY-MM-DD" (local). */
  date: string;
  /** 24-hour time, "HH:MM". */
  startTime: string;
  /** 24-hour time, "HH:MM". */
  endTime: string;
  /**
   * True when `endTime` falls on the day after `date` (a late-night event
   * whose end wraps past midnight, e.g. 23:30–00:30). Absent/false means
   * the end is on the same day as the start.
   */
  endTimeNextDay?: boolean;
  location: string;
  /** JS getDay() numbers: Sunday = 0 … Saturday = 6. Empty = no repeat. */
  repeatWeekdays: number[];
  alarms: AlarmSetting[];
  /** Original text the event was parsed from, if any. */
  sourceText?: string;
  createdAt: string;
}

export interface ParsedEvent {
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  /** True when `endTime` wraps past midnight to the next day. */
  endTimeNextDay: boolean;
  location: string;
  repeatWeekdays: number[];
}

/** Wake-up offsets offered in the UI, in minutes. */
export const OFFSET_OPTIONS = [60, 90, 120, 180];

/** Built-in ringtones. Custom uploads use their own ids. */
export const RINGTONES: { id: string; name: string }[] = [
  { id: 'morning-bell', name: 'Morning Bell' },
  { id: 'gentle-chime', name: 'Gentle Chime' },
  { id: 'sunrise', name: 'Sunrise' },
  { id: 'loud-beep', name: 'Loud Beep' },
];

export const DEFAULT_SNOOZE_MINUTES = 10;
export const DEFAULT_RINGTONE_ID = 'morning-bell';

export function newEventId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function newAlarm(offsetMinutes: number): AlarmSetting {
  return {
    id: newEventId(),
    offsetMinutes,
    label: alarmLabel(offsetMinutes),
    enabled: true,
    ringtoneId: DEFAULT_RINGTONE_ID,
    snoozeMinutes: DEFAULT_SNOOZE_MINUTES,
  };
}

/** Returns a new event with the given alarm's `enabled` set to exactly
 * `next` — the value the Toggle itself computed from its rendered state.
 * Other alarms are untouched, and an unknown `alarmId` returns the event
 * unchanged. Threading `next` (instead of re-deriving `!enabled` from a
 * possibly stale closure) is what makes a fast double-tap compose:
 * OFF then ON lands ON. */
export function withAlarmToggled(event: ScheduleEvent, alarmId: string, next: boolean): ScheduleEvent {
  if (!event.alarms.some((a) => a.id === alarmId)) {
    return event;
  }
  return {
    ...event,
    alarms: event.alarms.map((a) => (a.id === alarmId ? { ...a, enabled: next } : a)),
  };
}

/** Returns a new event with every alarm disabled (R5-C6/S27): the
 * record-only save for an event whose start is still ahead but whose
 * ring times have all passed — it is kept as a record, not refused. */
export function withAllAlarmsDisabled(event: ScheduleEvent): ScheduleEvent {
  return {
    ...event,
    alarms: event.alarms.map((a) => ({ ...a, enabled: false })),
  };
}

/** "2 hours before", "30 minutes before", "1.5 hours before". */
export function alarmLabel(offsetMinutes: number): string {
  if (offsetMinutes < 60) {
    return `${offsetMinutes} minute${offsetMinutes === 1 ? '' : 's'} before`;
  }
  const hours = offsetMinutes / 60;
  const hoursText = Number.isInteger(hours) ? String(hours) : String(hours);
  return `${hoursText} hour${hours === 1 ? '' : 's'} before`;
}
