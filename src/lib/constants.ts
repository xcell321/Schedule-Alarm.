// Shared named constants. (E3 owns the time constants in this file;
// the parse caps below were defined here first, under these exact
// names, so E3 could reuse them.)

/** Milliseconds in one minute — the single home for that literal (S30). */
export const MS_PER_MINUTE = 60_000;
/** Alarm horizon in days — matches `DEFAULT_HORIZON_DAYS` in
 * `alarmTimes.ts`: alarms are scheduled at most this far out. */
export const ALARM_HORIZON_DAYS = 28;
/** Warn this many days before the scheduled horizon runs out (R7 W19). */
export const HORIZON_WARNING_DAYS = 3;
/** Maximum characters of pasted text the schedule parser reads. */
export const MAX_PARSE_CHARS = 10000;
/** Maximum lines of pasted text the schedule parser reads. */
export const MAX_PARSE_LINES = 200;
