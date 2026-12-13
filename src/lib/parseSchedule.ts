// Plain-text schedule parsing. One event per line that has a time;
// lines without a time are ignored. Never hallucinates a time:
// if no time is found on a line, no event is produced for it.

import type { ParsedEvent } from './types';
import { MAX_PARSE_CHARS, MAX_PARSE_LINES } from './constants';

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

const WEEKDAY_WORDS: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2,
  wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5, sat: 6, saturday: 6,
};

// Built once at module load, not rebuilt per line (S44). Longest keys
// first so "monday" wins over "mon"; the trailing `s?` accepts plurals.
const WEEKDAY_WORD_RE = new RegExp(
  `\\b(${Object.keys(WEEKDAY_WORDS).sort((a, b) => b.length - a.length).join('|')})(day)?s?\\b`,
  'gi',
);

// "Room 204", "Room 12B", "Room 204-205"
const ROOM_RE = /\broom\s+\d+[a-z]?(?:\s*-\s*\d+[a-z]?)?\b/i;
// Table rooms from a class schedule photo: "CL 3" (computer lab) and
// "404 - NB" (numbered room, NB building). Only these two shapes.
const TABLE_ROOM_RE = /\b(?:CL\s*\d+|\d{3}\s*-\s*NB)\b/i;
// Standalone place names, only when they end the line (so "Lab" in a
// title like "IAS 301 — Lab" is not stolen as a location).
const PLACE_RE =
  /\b(library|gymnasium|gym|auditorium|cafeteria|chapel|laboratory|clinic|office|hall|classroom)\b\s*$/i;
const AT_PLACE_RE = /\bat\s+([A-Za-z][\w .&-]{0,40})\s*$/i;

const ISO_DATE_RE = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/;
const SLASH_DATE_RE = /\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/;
const MONTH_DATE_RE = new RegExp(
  `\\b(${Object.keys(MONTHS).join('|')})[a-z]*\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`,
  'i',
);

// Time range first: "8:00 – 10:00 AM", "8:00 AM - 10:00 AM", "13:00-14:30".
const RANGE_RE =
  /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*[–—-]\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i;
// Single 12-hour time: "8:00 AM", "8am", "8:30pm".
const AMPM_RE = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i;
// Bare 24-hour time: "08:00", "13:00".
const H24_RE = /(\d{1,2}):(\d{2})\b/;

interface FoundTime {
  start: string;
  end: string;
  /** True when `end` wraps past midnight to the next day. */
  endNextDay: boolean;
  /** [start, end) char offsets of the matched time text in the line. */
  span: [number, number];
}

function to24(hour: number, minute: number, ampm?: string): string | null {
  if (ampm) {
    const lower = ampm.toLowerCase();
    if (hour < 1 || hour > 12) return null;
    if (lower === 'am') hour = hour === 12 ? 0 : hour;
    else hour = hour === 12 ? 12 : hour + 12;
  } else if (hour < 0 || hour > 23) {
    return null;
  }
  if (minute < 0 || minute > 59) return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function addMinutes(time24: string, minutes: number): string {
  const [h, m] = time24.split(':').map(Number);
  const total = (h * 60 + m + minutes + 24 * 60) % (24 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function findTime(line: string, requireMarker = false): FoundTime | null {
  const range = RANGE_RE.exec(line);
  // A range is only a time range when it carries a time marker — a ":"
  // or an am/pm on at least one side. Bare "11-12" (a date range) and
  // "204-205" (a room range) are never times: single-time patterns are
  // tried first, and a marker-less range is never fallen back to.
  const rangeHasMarker =
    !!range &&
    (range[2] !== undefined || range[5] !== undefined || range[3] !== undefined || range[6] !== undefined);
  // Table rows (OCR) must never guess a missing AM/PM: a range whose
  // marker was misread or lost ("5:30-7:00 FM", "5:30-7:00") is not a
  // time at all — the row drops to "could not be read" instead of
  // becoming a 5:30 AM alarm for a 5:30 PM class.
  const rangeHasAmPm = !!range && (range[3] !== undefined || range[6] !== undefined);
  if (range && rangeHasMarker && (!requireMarker || rangeHasAmPm)) {
    const endAmpm = range[6] ?? range[3];
    const startAmpm = range[3] ?? range[6];
    let start = to24(Number(range[1]), Number(range[2] ?? 0), startAmpm);
    const end = to24(Number(range[4]), Number(range[5] ?? 0), endAmpm);
    // "11:00 - 1:00 PM": only the end carries AM/PM, so the start inherits
    // PM — but 11 PM is after 1 PM, so the range really means 11 AM–1 PM.
    // Fall back to AM for the start when that yields start < end.
    if (
      start && end && range[3] === undefined && range[6] !== undefined &&
      range[6].toLowerCase() === 'pm' && start > end
    ) {
      const amStart = to24(Number(range[1]), Number(range[2] ?? 0), 'am');
      if (amStart && amStart < end) start = amStart;
    }
    if (start && end) {
      // Zero-padded "HH:MM" compares chronologically, so an end earlier
      // than the start means it wrapped past midnight.
      return { start, end, endNextDay: end < start, span: [range.index, range.index + range[0].length] };
    }
    // A range-looking match that is not a valid time is not a time at all;
    // fall through to the single-time patterns instead of giving up.
  }

  const ampm = AMPM_RE.exec(line);
  if (ampm) {
    const start = to24(Number(ampm[1]), Number(ampm[2] ?? 0), ampm[3]);
    if (start) {
      const end = addMinutes(start, 60);
      return { start, end, endNextDay: end < start, span: [ampm.index, ampm.index + ampm[0].length] };
    }
  }

  // A bare 24-hour time ("08:00", "13:00") is a guess too when the
  // table path requires a marker — skip it there, same as the range.
  const h24 = requireMarker ? null : H24_RE.exec(line);
  if (h24) {
    const start = to24(Number(h24[1]), Number(h24[2]));
    if (start) {
      const end = addMinutes(start, 60);
      return { start, end, endNextDay: end < start, span: [h24.index, h24.index + h24[0].length] };
    }
  }
  return null;
}

function toIsoDate(year: number, month: number, day: number): string | null {
  const d = new Date(year, month, day);
  if (d.getFullYear() !== year || d.getMonth() !== month || d.getDate() !== day) return null;
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function findDate(line: string, baseDate: Date): { iso: string; span: [number, number] } | null {
  const iso = ISO_DATE_RE.exec(line);
  if (iso) {
    const date = toIsoDate(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    if (date) return { iso: date, span: [iso.index, iso.index + iso[0].length] };
  }
  const slash = SLASH_DATE_RE.exec(line);
  if (slash) {
    let year = Number(slash[3]);
    if (year < 100) year += 2000;
    // Day first (DD/MM/YYYY), as used in the Philippines: group 1 is the
    // day, group 2 the month.
    const date = toIsoDate(year, Number(slash[2]) - 1, Number(slash[1]));
    if (date) return { iso: date, span: [slash.index, slash.index + slash[0].length] };
  }
  const named = MONTH_DATE_RE.exec(line);
  if (named) {
    // "Dec 10-11" is a date range, not a single date — leave the whole
    // range in the title instead of consuming "Dec 10" and letting the
    // range regex eat "11-12" as a time.
    if (/^\s*-\s*\d/.test(line.slice(named.index + named[0].length))) return null;
    const month = MONTHS[named[1].toLowerCase()];
    const year = named[3] ? Number(named[3]) : baseDate.getFullYear();
    const date = toIsoDate(year, month, Number(named[2]));
    if (date) {
      // Also swallow a leading weekday ("Fri, Dec 11") so it is not
      // mistaken for a repeat weekday later.
      let start = named.index;
      const before = line.slice(0, start);
      const weekdayPrefix = /(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(day)?,\s*$/i.exec(before);
      if (weekdayPrefix) start = weekdayPrefix.index;
      return { iso: date, span: [start, named.index + named[0].length] };
    }
  }
  return null;
}

/**
 * Letter codes like "MWF", "TTh" or "MTWHFSU", matched case-insensitively.
 * "Th" is Thursday only (never Tue+Thu). A lone "U" is Sunday, and the
 * standalone two-letter code "SU" is Sunday too — but inside a longer
 * code the letters stay separate, so "MTWHFSU" is the full week.
 *
 * A token counts only if it is a known day code (KNOWN_DAY_CODES) AND it
 * is not a course code: a code immediately followed by a number ("MUS 101",
 * "HUM 101") is a course, never a repeat. All tokens are scanned; the
 * first token passing both guards wins, so "MUS 101 MWF" yields MWF.
 * Words merely made of day letters ("MUSH") are not in the allowlist and
 * never count. The span of the winning token is returned so the caller
 * removes exactly that token from the title.
 */
const KNOWN_DAY_CODES = [
  'M', 'T', 'W', 'H', 'F', 'S', 'U',
  'MW', 'MF', 'WF', 'MWF', 'TTh',
  'MTW', 'MTWF', 'MTWHF', 'MTWHFS', 'MTWHFSU',
  // 'MTWTH' is not in the plan's list, but the B1 pin "MTWTh 8:00 AM"
  // (Mon–Thu) predates this round and must keep passing.
  'MTWTH',
  'TH', 'SU',
];
const KNOWN_DAY_CODES_UPPER = new Set(KNOWN_DAY_CODES.map((c) => c.toUpperCase()));

/** True when the text right after a token starts a course number, not a time. */
function followedByCourseNumber(text: string, tokenEnd: number): boolean {
  const rest = text.slice(tokenEnd);
  const m = /^\s*(\d+)/.exec(rest);
  if (!m) return false;
  const after = rest.slice(m[0].length);
  // A number that starts a time ("8:00", "8 AM") is not a course number,
  // so "MWF 8:00 AM" still counts as MWF.
  if (/^:/.test(after)) return false;
  if (/^\s*(am|pm)\b/i.test(after)) return false;
  return true;
}

function parseLetterCodes(text: string): { days: number[]; span: [number, number] | null } {
  for (const m of text.matchAll(/\b([MTWHFSU]{1,7})\b/gi)) {
    const code = m[1].toUpperCase();
    if (!KNOWN_DAY_CODES_UPPER.has(code)) continue;
    const end = (m.index ?? 0) + m[0].length;
    if (followedByCourseNumber(text, end)) continue;
    const span: [number, number] = [m.index ?? 0, end];
    if (code === 'SU') return { days: [0], span };
    const found: number[] = [];
    for (let i = 0; i < code.length; i++) {
      const ch = code[i];
      if (ch === 'M') found.push(1);
      else if (ch === 'T') {
        if (code[i + 1] === 'H') { found.push(4); i++; } else found.push(2);
      } else if (ch === 'W') found.push(3);
      else if (ch === 'H') found.push(4);
      else if (ch === 'F') found.push(5);
      else if (ch === 'S') found.push(6);
      else if (ch === 'U') found.push(0);
    }
    return { days: found, span };
  }
  return { days: [], span: null };
}

function findRepeat(text: string): { days: number[]; span: [number, number] | null } {
  const days: number[] = [];
  let first = -1;
  let last = -1;
  // matchAll on the shared regex: no per-call RegExp build, and no
  // shared lastIndex state to reset between lines.
  for (const m of text.matchAll(WEEKDAY_WORD_RE)) {
    const day = WEEKDAY_WORDS[m[1].toLowerCase()];
    if (day !== undefined && !days.includes(day)) days.push(day);
    if (first === -1) first = m.index ?? -1;
    last = (m.index ?? 0) + m[0].length;
  }
  if (days.length > 0) {
    // Widen the span to swallow "every", "&", "/" and "," around the words.
    let start = first;
    let end = last;
    const before = text.slice(0, start);
    const every = /\bevery\s+$/i.exec(before);
    if (every) start = every.index;
    const after = text.slice(end);
    const tail = /^[\s,&/]*(?:and\s+)?/i.exec(after);
    if (tail) end += tail[0].length;
    return { days: days.sort((a, b) => a - b), span: [start, end] };
  }

  const letters = parseLetterCodes(text);
  if (letters.days.length > 0 && letters.span) {
    return { days: [...new Set(letters.days)].sort((a, b) => a - b), span: letters.span };
  }

  if (/\bevery\s+day\b/i.test(text)) return { days: [0, 1, 2, 3, 4, 5, 6], span: null };
  if (/\bweekdays?\b/i.test(text)) return { days: [1, 2, 3, 4, 5], span: null };
  return { days: [], span: null };
}

function removeSpan(text: string, span: [number, number] | null): string {
  if (!span) return text;
  return `${text.slice(0, span[0])} ${text.slice(span[1])}`;
}

function cleanTitle(text: string): string {
  // Collapse whitespace and strip leftover separators at the edges only.
  // Internal punctuation (e.g. the "—" in "IAS 301 — Lab") is kept.
  return text
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,·|–—-]+|[\s,·|–—-]+$/g, '')
    .trim();
}

function parseLine(line: string, baseDate: Date, requireMarker = false): ParsedEvent | null {
  // The date is removed first, then the time is found exactly once in
  // the shortened line (S44) — its span is already in `rest` coordinates,
  // so no second findTime call is needed to re-locate it.
  let rest = line;
  const date = findDate(line, baseDate);
  if (date) rest = removeSpan(rest, date.span);
  const time = findTime(rest, requireMarker);
  if (!time) return null; // never hallucinate a time
  rest = removeSpan(rest, time.span);

  // Table rooms are read BEFORE the repeat days: after the time is
  // removed, a day code sits directly in front of the room number
  // ("TTh 404 - NB"), and parseLetterCodes would read that number as
  // a course number and refuse the day code. "CL 3" / "404 - NB" can
  // never be a weekday or a title word, so pulling them out first is
  // safe — the "Room 204" / place fallback below still runs after the
  // repeat scan, so "Lab at Gym Mon" keeps its Monday.
  let location = '';
  const tableRoom = TABLE_ROOM_RE.exec(rest);
  if (tableRoom) {
    location = tableRoom[0].replace(/\s+/g, ' ');
    rest = removeSpan(rest, [tableRoom.index, tableRoom.index + tableRoom[0].length]);
  }

  // Repeat weekdays are read before the location is extracted, so a
  // trailing weekday ("Lab at Gym Mon") survives as repeat data instead
  // of being swallowed into the location. The date was already removed
  // above, so the weekday in "Fri, Dec 11" is never mistaken for one.
  const repeat = findRepeat(rest);
  if (repeat.span) rest = removeSpan(rest, repeat.span);

  if (!location) {
    const room = ROOM_RE.exec(rest);
    if (room) {
      location = room[0].replace(/\s+/g, ' ');
      rest = removeSpan(rest, [room.index, room.index + room[0].length]);
    } else {
      const place = PLACE_RE.exec(rest) ?? AT_PLACE_RE.exec(rest);
      if (place) {
        location = (place[1] ?? place[0]).trim();
        // "at Gym": the "at" belongs to the location phrase, not the title.
        let start = place.index;
        const atBefore = /\bat\s+$/i.exec(rest.slice(0, start));
        if (atBefore) start = atBefore.index;
        rest = removeSpan(rest, [start, place.index + place[0].length]);
      }
    }
  }

  const title = cleanTitle(rest) || 'Untitled event';
  return {
    title,
    date: date ? date.iso : toIsoDate(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate())!,
    startTime: time.start,
    endTime: time.end,
    endTimeNextDay: time.endNextDay,
    location,
    repeatWeekdays: repeat.days,
  };
}

/**
 * Parse schedule text into events, reporting what was dropped.
 * One event per line that has a time; lines without a time are listed in
 * `dropped` instead of being lost silently. Input is bounded by the
 * `MAX_PARSE_*` caps: only the capped prefix is parsed, and every line
 * past the caps is reported in `dropped` too.
 */
export interface ParseResult {
  events: ParsedEvent[];
  /** Non-empty lines that produced no event, in input order. */
  dropped: string[];
  /** Number of dropped lines (`dropped.length`). */
  droppedCount: number;
}

export function parseSchedule(
  text: string,
  baseDate: Date = new Date(),
  options: { requireTimeMarker?: boolean } = {},
): ParseResult {
  const lines = text.split(/\r?\n/);
  // Line cap: only the first MAX_PARSE_LINES lines are read.
  const overLineCap = lines.slice(MAX_PARSE_LINES).filter((line) => line.trim() !== '');
  const cappedLines = lines.slice(0, MAX_PARSE_LINES);
  // Character cap: only the prefix that fits in MAX_PARSE_CHARS is read.
  // The cap cuts between lines, never mid-line, so no half-line is parsed.
  const kept: string[] = [];
  let used = 0;
  let cutAt = cappedLines.length;
  for (let i = 0; i < cappedLines.length; i++) {
    const cost = (kept.length === 0 ? 0 : 1) + cappedLines[i].length;
    if (used + cost > MAX_PARSE_CHARS) {
      cutAt = i;
      break;
    }
    kept.push(cappedLines[i]);
    used += cost;
  }
  const overCharCap = cappedLines.slice(cutAt).filter((line) => line.trim() !== '');

  const events: ParsedEvent[] = [];
  const unparsed: string[] = [];
  for (const rawLine of kept) {
    const line = rawLine.trim();
    if (!line) continue;
    const event = parseLine(line, baseDate, options.requireTimeMarker ?? false);
    if (event) events.push(event);
    else unparsed.push(line);
  }
  const dropped = [...unparsed, ...overCharCap, ...overLineCap];
  return { events, dropped, droppedCount: dropped.length };
}

/**
 * Parse schedule text into events. One event per line that has a time;
 * lines without a time are ignored. Dates default to `baseDate` (or
 * today) when a line carries no date of its own.
 */
export function parseScheduleText(text: string, baseDate: Date = new Date()): ParsedEvent[] {
  return parseSchedule(text, baseDate).events;
}

// --- Table rows from an OCR'd schedule photo (Cloud OCR, T3) ---

// A table row starts with a subject code: "IS 3", "IT ELEC 2",
// "RESEARCH 1", "GE 14".
const TABLE_SUBJECT_CODE_RE = /^([A-Z]{2,}(?:\s+[A-Z]{2,})?\s*\d+)\s+/;
// A trailing instructor name: "Salveron, Mark Andrew", "Abao, Niño".
const TABLE_INSTRUCTOR_RE =
  /\s+[A-ZÀ-ÿ][A-Za-zÀ-ÿ'’-]*,\s*[A-ZÀ-ÿ][A-Za-zÀ-ÿ'’-]+(?:\s+[A-ZÀ-ÿ][A-Za-zÀ-ÿ'’-]+)*\s*$/;
// The Units column: one digit between the title and the day code,
// e.g. the "3" in "... Society 3 TTh 5:30 ...". Longest day codes
// first so "TTh" wins over "T".
const TABLE_DAY_CODES = [...KNOWN_DAY_CODES].sort((a, b) => b.length - a.length).join('|');
const TABLE_UNITS_RE = new RegExp(`\\s\\d(?=\\s+(?:${TABLE_DAY_CODES})\\s+\\d)`, 'gi');

/**
 * Reshape one OCR'd table row into the pasted-text shape the base
 * parser already handles. Returns null for a row that looks like a
 * class row (subject code up front) but carries no day code the parser
 * would recognize — its days were misread, so it must drop to "could
 * not be read" instead of becoming a wrong one-off event. Header rows
 * ("Subject No. ...", "Third Year – Section A") need no special case:
 * they carry no time and drop on their own.
 */
function normalizeTableLine(rawLine: string): string | null {
  let line = rawLine.trim();
  // Pipes and tabs are column separators, not title text.
  line = line.replace(/[|\t]/g, ' ');
  // "NN" is noon: "9:30-12:00 NN" reads as 9:30 AM–12:00 PM via the
  // base parser's AM-fallback rule once it says PM.
  line = line.replace(/\bNN\b/gi, 'PM');
  // A day code split by OCR ("T Th") is still TTh.
  line = line.replace(/\bT\s+Th\b/gi, 'TTh');
  // The instructor is not part of the event title.
  line = line.replace(TABLE_INSTRUCTOR_RE, '');
  // The Units digit is not part of the event title either.
  line = line.replace(TABLE_UNITS_RE, '');
  // A class row with no recognizable day code is a misread, not a
  // one-off: exclude it so it lands in `dropped`.
  if (TABLE_SUBJECT_CODE_RE.test(line) && findRepeat(line).days.length === 0) return null;
  // Subject code first, so the Home list reads like the schedule:
  // "IS 3 — Gender & Society".
  line = line.replace(TABLE_SUBJECT_CODE_RE, '$1 — ');
  return line;
}

/**
 * Parse OCR'd table text (one schedule row per line) into events.
 * Same result shape as `parseSchedule`, with two table-only rules:
 * a time range must carry AM/PM (a lost marker is never guessed),
 * and a class row with no recognizable day code is dropped, never
 * saved as a wrong event. Everything still goes through the
 * preview-before-save draft cards — nothing here saves anything.
 */
export function parseScheduleTableText(text: string, baseDate: Date = new Date()): ParseResult {
  const kept: string[] = [];
  const excluded: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const normalized = normalizeTableLine(line);
    if (normalized === null) {
      excluded.push(line);
      continue;
    }
    kept.push(normalized);
  }
  const result = parseSchedule(kept.join('\n'), baseDate, { requireTimeMarker: true });
  const dropped = [...result.dropped, ...excluded];
  return { events: result.events, dropped, droppedCount: dropped.length };
}

/** "08:00" -> "8:00 AM". Returns the input unchanged if it is not HH:MM. */
export function formatTime12h(time24: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time24.trim());
  if (!m) return time24;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return time24;
  const ampm = hour < 12 ? 'AM' : 'PM';
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${hour12}:${m[2]} ${ampm}`;
}

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** "2026-12-11" -> "Fri, Dec 11, 2026". Returns input if not a valid date. */
export function formatDateLong(isoDate: string): string {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(isoDate.trim());
  if (!m) return isoDate;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) {
    return isoDate;
  }
  return `${WEEKDAY_SHORT[d.getDay()]}, ${MONTH_SHORT[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}
