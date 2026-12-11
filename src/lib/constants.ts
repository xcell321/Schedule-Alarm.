// Shared named constants. (E3 owns the time constants in this file;
// the parse caps below were defined here first, under these exact
// names, so E3 could reuse them.)

/** Milliseconds in one minute — the single home for that literal (S30). */
export const MS_PER_MINUTE = 60_000;
/** Maximum characters of pasted text the schedule parser reads. */
export const MAX_PARSE_CHARS = 10000;
/** Maximum lines of pasted text the schedule parser reads. */
export const MAX_PARSE_LINES = 200;
