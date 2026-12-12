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
/** Events per reconcile chunk (R9 W11): one chunk holds the shared
 * write queue only briefly at student scale, so a save issued
 * mid-pass lands between chunks instead of blocking behind the
 * whole loop. */
export const RECONCILE_CHUNK_EVENTS = 25;
/** Maximum in-flight notification-bridge calls per reconcile chunk
 * (R9 W11): inside the audit's suggested 8–16 range — the per-event
 * schedule calls run in groups of this size, never all at once. */
export const RECONCILE_BRIDGE_CONCURRENCY = 8;
