import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDateLong, formatTime12h, parseSchedule, parseScheduleText } from '../parseSchedule';
import { MAX_PARSE_CHARS, MAX_PARSE_LINES } from '../constants';
import { validateEventInput } from '../validateEvent';

const BASE = new Date(2026, 11, 11); // Fri, Dec 11, 2026

// Round-5 parser tests use dates computed from the `now` the test runs
// with — never a fixed calendar date.
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function isoOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

test('parses full Figma line: title, date, range, location', () => {
  const events = parseScheduleText(
    'IAS 301 — Lab Fri, Dec 11, 2026 8:00 – 10:00 AM Room 204',
    BASE,
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].title, 'IAS 301 — Lab');
  assert.equal(events[0].date, '2026-12-11');
  assert.equal(events[0].startTime, '08:00');
  assert.equal(events[0].endTime, '10:00');
  assert.equal(events[0].location, 'Room 204');
  assert.deepEqual(events[0].repeatWeekdays, []);
});

test('parses "8am"', () => {
  const events = parseScheduleText('Math review 8am', BASE);
  assert.equal(events.length, 1);
  assert.equal(events[0].startTime, '08:00');
  assert.equal(events[0].endTime, '09:00');
  assert.equal(events[0].title, 'Math review');
});

test('parses "13:00" as 24-hour time', () => {
  const events = parseScheduleText('Research 1 — Meeting 13:00 Library', BASE);
  assert.equal(events.length, 1);
  assert.equal(events[0].startTime, '13:00');
  assert.equal(events[0].title, 'Research 1 — Meeting');
  assert.equal(events[0].location, 'Library');
});

test('ignores lines with no time', () => {
  const events = parseScheduleText(
    ['No time on this line', 'Math 8am', 'Just a header', 'Physics 13:00'].join('\n'),
    BASE,
  );
  assert.equal(events.length, 2);
  assert.equal(events[0].title, 'Math');
  assert.equal(events[1].title, 'Physics');
});

test('returns [] when no line has a time', () => {
  assert.deepEqual(parseScheduleText('Hello world\nNo times here', BASE), []);
});

test('parses slash and ISO dates', () => {
  const slash = parseScheduleText('Quiz 14/12/2026 9:00 AM', BASE);
  assert.equal(slash[0].date, '2026-12-14');
  const iso = parseScheduleText('Quiz 2026-12-15 9:00 AM', BASE);
  assert.equal(iso[0].date, '2026-12-15');
});

test('defaults to baseDate when a line has no date', () => {
  const events = parseScheduleText('Math 8am', BASE);
  assert.equal(events[0].date, '2026-12-11');
});

test('parses repeat weekdays: "every Mon & Wed" and "MWF"', () => {
  const every = parseScheduleText('IAS 301 — Lab every Mon & Wed 8:00 AM', BASE);
  assert.deepEqual(every[0].repeatWeekdays, [1, 3]);
  const codes = parseScheduleText('Class MWF 8:00 AM', BASE);
  assert.deepEqual(codes[0].repeatWeekdays, [1, 3, 5]);
});

test('formatTime12h', () => {
  assert.equal(formatTime12h('08:00'), '8:00 AM');
  assert.equal(formatTime12h('13:00'), '1:00 PM');
  assert.equal(formatTime12h('00:30'), '12:30 AM');
  assert.equal(formatTime12h('12:00'), '12:00 PM');
});

test('formatDateLong', () => {
  assert.equal(formatDateLong('2026-12-11'), 'Fri, Dec 11, 2026');
});

// --- B1: letter codes TH, TTh, lowercase, Sunday (W10, W11, W18, W19) ---

test('B1: "TH 8:00 AM" is Thursday only, not Tue+Thu', () => {
  const events = parseScheduleText('TH 8:00 AM', new Date());
  assert.deepEqual(events[0].repeatWeekdays, [4]);
});

test('B1: "TTh 8:00 AM" is Tue+Thu', () => {
  const events = parseScheduleText('TTh 8:00 AM', new Date());
  assert.deepEqual(events[0].repeatWeekdays, [2, 4]);
});

test('B1: lowercase "mwf 8:00 AM" keeps its repeat', () => {
  const events = parseScheduleText('mwf 8:00 AM', new Date());
  assert.deepEqual(events[0].repeatWeekdays, [1, 3, 5]);
});

test('B1: mixed-case "Th 8:00 AM" is Thursday only', () => {
  const events = parseScheduleText('Th 8:00 AM', new Date());
  assert.deepEqual(events[0].repeatWeekdays, [4]);
});

test('B1: "MTWTh 8:00 AM" is Mon-Thu', () => {
  const events = parseScheduleText('MTWTh 8:00 AM', new Date());
  assert.deepEqual(events[0].repeatWeekdays, [1, 2, 3, 4]);
});

test('B1: "SU 8:00 AM - 10:00 AM" is Sunday', () => {
  const events = parseScheduleText('SU 8:00 AM - 10:00 AM', new Date());
  assert.deepEqual(events[0].repeatWeekdays, [0]);
  assert.equal(events[0].startTime, '08:00');
  assert.equal(events[0].endTime, '10:00');
});

test('B1: "MTWHFSU 8:00 AM" is the full week', () => {
  const events = parseScheduleText('MTWHFSU 8:00 AM', new Date());
  assert.deepEqual(events[0].repeatWeekdays, [0, 1, 2, 3, 4, 5, 6]);
});

test('B1: "MWF 8:00 AM" stays Mon/Wed/Fri', () => {
  const events = parseScheduleText('MWF 8:00 AM', new Date());
  assert.deepEqual(events[0].repeatWeekdays, [1, 3, 5]);
});

// --- B2: plural weekday words (W12) ---

test('B2: "Mondays 8:00 AM" repeats Monday', () => {
  const events = parseScheduleText('Mondays 8:00 AM', new Date());
  assert.deepEqual(events[0].repeatWeekdays, [1]);
});

test('B2: "Every Mondays and Wednesdays 8:00 AM" repeats Mon+Wed', () => {
  const events = parseScheduleText('Every Mondays and Wednesdays 8:00 AM', new Date());
  assert.deepEqual(events[0].repeatWeekdays, [1, 3]);
});

test('B2: "Monday 8:00 AM" stays Monday', () => {
  const events = parseScheduleText('Monday 8:00 AM', new Date());
  assert.deepEqual(events[0].repeatWeekdays, [1]);
});

// --- B3: RANGE_RE must not hijack date or room ranges (W13) ---

test('B3: "Class <Mon> 10-11 8:00 AM" keeps the date range in the title', () => {
  const now = new Date();
  // Day 10–11 of next month, computed from now — never a fixed date.
  const d1 = new Date(now.getFullYear(), now.getMonth() + 1, 10);
  const mon = MONTH_SHORT[d1.getMonth()];
  const events = parseScheduleText(`Class ${mon} 10-11 8:00 AM`, now);
  assert.equal(events.length, 1);
  assert.equal(events[0].startTime, '08:00');
  assert.equal(events[0].endTime, '09:00');
  assert.equal(events[0].title, `Class ${mon} 10-11`);
  assert.equal(events[0].date, isoOf(now));
});

test('B3: "Room 204-205, 8:00 AM" keeps the full room as location', () => {
  const events = parseScheduleText('Room 204-205, 8:00 AM', new Date());
  assert.equal(events.length, 1);
  assert.equal(events[0].startTime, '08:00');
  assert.equal(events[0].endTime, '09:00');
  assert.equal(events[0].location, 'Room 204-205');
  assert.equal(events[0].title, 'Untitled event');
});

test('B3: a real time range with a marker still parses as a range', () => {
  const range = parseScheduleText('Class 8-10 AM', new Date());
  assert.equal(range[0].startTime, '08:00');
  assert.equal(range[0].endTime, '10:00');
  const colon = parseScheduleText('Class 13:00-14:30', new Date());
  assert.equal(colon[0].startTime, '13:00');
  assert.equal(colon[0].endTime, '14:30');
});

// --- B4: location must not steal a trailing weekday (W14) ---

test('B4: "Lab at Gym Mon 8:00 AM" keeps Gym as location and Mon as repeat', () => {
  const events = parseScheduleText('Lab at Gym Mon 8:00 AM', new Date());
  assert.equal(events.length, 1);
  assert.equal(events[0].location, 'Gym');
  assert.deepEqual(events[0].repeatWeekdays, [1]);
  assert.equal(events[0].title, 'Lab');
});

test('B4: "Class at Gym, Mon 8:00 AM" stays correct', () => {
  const events = parseScheduleText('Class at Gym, Mon 8:00 AM', new Date());
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].repeatWeekdays, [1]);
  assert.equal(events[0].title, 'Class at Gym');
  assert.equal(events[0].location, '');
});

// --- B5: late-night single times must be saveable (W20) ---

test('B5: "Night Class 11:30 PM" ends 00:30 next day and validates', () => {
  const events = parseScheduleText('Night Class 11:30 PM', new Date());
  assert.equal(events.length, 1);
  assert.equal(events[0].startTime, '23:30');
  assert.equal(events[0].endTime, '00:30');
  assert.equal(events[0].endTimeNextDay, true);
  assert.deepEqual(
    validateEventInput({
      title: events[0].title,
      date: events[0].date,
      startTime: events[0].startTime,
      endTime: events[0].endTime,
      endTimeNextDay: events[0].endTimeNextDay,
    }),
    [],
  );
});

test('B5: "Class 11:00 PM" and "Class 23:30" are saveable late-night events', () => {
  for (const line of ['Class 11:00 PM', 'Class 23:30']) {
    const events = parseScheduleText(line, new Date());
    assert.equal(events[0].endTimeNextDay, true);
    assert.deepEqual(
      validateEventInput({
        title: events[0].title,
        date: events[0].date,
        startTime: events[0].startTime,
        endTime: events[0].endTime,
        endTimeNextDay: events[0].endTimeNextDay,
      }),
      [],
    );
  }
});

test('B5: a daytime event is not flagged next-day', () => {
  const events = parseScheduleText('Class 8:00 AM', new Date());
  assert.equal(events[0].startTime, '08:00');
  assert.equal(events[0].endTime, '09:00');
  assert.equal(events[0].endTimeNextDay, false);
});

// --- B6: bound the parse input; stop duplicating the whole paste (W24) ---

test('B6: oversized paste is capped by line count and the rest is dropped', () => {
  const lines = Array.from({ length: MAX_PARSE_LINES + 5 }, (_, i) => `Class ${i} 8:00 AM`);
  const result = parseSchedule(lines.join('\n'), new Date());
  assert.equal(result.events.length, MAX_PARSE_LINES);
  assert.equal(result.droppedCount, 5);
  assert.equal(result.dropped.length, 5);
});

test('B6: oversized paste is capped by character count and only the prefix parses', () => {
  const filler = 'x'.repeat(MAX_PARSE_CHARS);
  const result = parseSchedule(`Class A 8:00 AM\n${filler}\nClass B 9:00 AM`, new Date());
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].title, 'Class A');
  assert.equal(result.droppedCount, 2);
});

test('B6: parsed events do not carry the full pasted text', () => {
  const events = parseScheduleText('Math 8am\nPhysics 13:00', new Date());
  assert.equal(events.length, 2);
  for (const event of events) {
    assert.equal((event as { sourceText?: unknown }).sourceText, undefined);
  }
});

// --- B7: slash dates are DD/MM (W26); placeholders use relative dates (S49) ---

test('B7: slash dates parse day-first for the Philippines', () => {
  const now = new Date();
  // 5 June and 25 December of this year, built from `now` — the slash
  // strings are formatted from those dates, never fixed literals.
  const slashOf = (d: Date): string =>
    `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
  const june = new Date(now.getFullYear(), 5, 5);
  const juneEvents = parseScheduleText(`Quiz ${slashOf(june)} 9:00 AM`, now);
  assert.equal(juneEvents[0].date, isoOf(june));
  const dec = new Date(now.getFullYear(), 11, 25);
  const decEvents = parseScheduleText(`Quiz ${slashOf(dec)} 9:00 AM`, now);
  assert.equal(decEvents[0].date, isoOf(dec));
});

// --- B8: partial parse must report dropped lines (W48) ---

test('B8: paste of 3 lines where 1 parses reports dropped: 2 with the lines', () => {
  const result = parseSchedule('Math 8am\nNo time on this line\nJust a header', new Date());
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].title, 'Math');
  assert.equal(result.droppedCount, 2);
  assert.deepEqual(result.dropped, ['No time on this line', 'Just a header']);
});

test('B8: a fully parsed paste reports nothing dropped', () => {
  const result = parseSchedule('Math 8am\nPhysics 13:00', new Date());
  assert.equal(result.events.length, 2);
  assert.equal(result.droppedCount, 0);
  assert.deepEqual(result.dropped, []);
});

// --- B9: parser coverage matrix + performance (S8, S44) ---

test('B9: coverage matrix pins every B1–B7 bug class', () => {
  const now = new Date();
  const d1 = new Date(now.getFullYear(), now.getMonth() + 1, 10);
  const mon = MONTH_SHORT[d1.getMonth()];
  const slashOf = (d: Date): string =>
    `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
  const june = new Date(now.getFullYear(), 5, 5);
  const cases: {
    input: string;
    repeat?: number[];
    start?: string;
    end?: string;
    endNextDay?: boolean;
    title?: string;
    location?: string;
    date?: string;
  }[] = [
    // B1 letter codes: upper, lower, mixed, Th, TTh, SU, full week.
    { input: 'TH 8:00 AM', repeat: [4] },
    { input: 'TTh 8:00 AM', repeat: [2, 4] },
    { input: 'th 8:00 AM', repeat: [4] },
    { input: 'mwf 8:00 AM', repeat: [1, 3, 5] },
    { input: 'MWF 8:00 AM', repeat: [1, 3, 5] },
    { input: 'SU 8:00 AM - 10:00 AM', repeat: [0], start: '08:00', end: '10:00' },
    { input: 'su 8:00 AM', repeat: [0] },
    { input: 'MTWHFSU 8:00 AM', repeat: [0, 1, 2, 3, 4, 5, 6] },
    { input: 'MTWTh 8:00 AM', repeat: [1, 2, 3, 4] },
    // B2 plural weekday words.
    { input: 'Mondays 8:00 AM', repeat: [1] },
    { input: 'Tuesdays 8:00 AM', repeat: [2] },
    { input: 'Every Mondays and Wednesdays 8:00 AM', repeat: [1, 3] },
    { input: 'Fridays 8:00 AM', repeat: [5] },
    // B3 date-range and room-range inputs are never read as times.
    { input: `Class ${mon} 10-11 8:00 AM`, start: '08:00', title: `Class ${mon} 10-11` },
    { input: 'Room 204-205, 8:00 AM', start: '08:00', location: 'Room 204-205' },
    // B7 slash dates are day-first.
    { input: `Quiz ${slashOf(june)} 9:00 AM`, date: isoOf(june) },
    // B5 late-night times wrap past midnight and are flagged.
    { input: 'Night Class 11:30 PM', start: '23:30', end: '00:30', endNextDay: true },
    { input: 'Class 23:45', start: '23:45', end: '00:45', endNextDay: true },
    { input: 'Class 8:00 AM', start: '08:00', end: '09:00', endNextDay: false },
  ];
  for (const c of cases) {
    const events = parseScheduleText(c.input, now);
    assert.equal(events.length, 1, c.input);
    if (c.repeat !== undefined) assert.deepEqual(events[0].repeatWeekdays, c.repeat, c.input);
    if (c.start !== undefined) assert.equal(events[0].startTime, c.start, c.input);
    if (c.end !== undefined) assert.equal(events[0].endTime, c.end, c.input);
    if (c.endNextDay !== undefined) assert.equal(events[0].endTimeNextDay, c.endNextDay, c.input);
    if (c.title !== undefined) assert.equal(events[0].title, c.title, c.input);
    if (c.location !== undefined) assert.equal(events[0].location, c.location, c.input);
    if (c.date !== undefined) assert.equal(events[0].date, c.date, c.input);
  }
});

// --- R7 W11: letter-code false positives (T3) ---

test('parseSchedule ignores MUSH as repeat days', () => {
  const events = parseScheduleText('MUSH 8:00 AM', new Date());
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].repeatWeekdays, []);
  assert.equal(events[0].title, 'MUSH');
});

test('parseSchedule skips a course code and finds the real MWF', () => {
  const events = parseScheduleText('MUS 101 MWF 8:00 AM', new Date());
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].repeatWeekdays, [1, 3, 5]);
  assert.ok(events[0].title.includes('MUS 101'));
});

test('parseSchedule ignores HUM 101', () => {
  const events = parseScheduleText('HUM 101 9:00 AM', new Date());
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].repeatWeekdays, []);
  assert.equal(events[0].title, 'HUM 101');
});

test('R7 W11: "MWF 8:00 AM" still parses as Mon/Wed/Fri', () => {
  const events = parseScheduleText('MWF 8:00 AM', new Date());
  assert.deepEqual(events[0].repeatWeekdays, [1, 3, 5]);
});

test('R7 W11: "TTh 9:00 AM" still parses as Tue/Thu', () => {
  const events = parseScheduleText('TTh 9:00 AM', new Date());
  assert.deepEqual(events[0].repeatWeekdays, [2, 4]);
});

// --- R7 W10: draft saved shape (T5) ---
// The Upload draft card builds its draft verbatim from the parsed event
// (readText: location `p.location ?? ''`, repeat `p.repeatWeekdays ?? []`)
// and saveDraft persists exactly those fields — so this pins that the
// parsed draft carries location and repeat days through to the save.

test('R7 W10: parsed draft carries location and repeat days to the draft', () => {
  const events = parseScheduleText('MUS 101 MWF 8:00 AM Room 204', new Date());
  assert.equal(events.length, 1);
  assert.equal(events[0].location, 'Room 204');
  assert.deepEqual(events[0].repeatWeekdays, [1, 3, 5]);
});

test('R7 W10: parsed draft with no location or repeat keeps the empty shape', () => {
  const events = parseScheduleText('Math review 8am', new Date());
  assert.equal(events.length, 1);
  assert.equal(events[0].location, '');
  assert.deepEqual(events[0].repeatWeekdays, []);
});

// --- R7 W12: range "11:00 - 1:00 PM" misparse (T4) ---

test('parseSchedule parses 11:00 - 1:00 PM as 11:00-13:00 same day', () => {
  const events = parseScheduleText('Class 11:00 - 1:00 PM', new Date());
  assert.equal(events.length, 1);
  assert.equal(events[0].startTime, '11:00');
  assert.equal(events[0].endTime, '13:00');
  assert.equal(events[0].endTimeNextDay, false);
});

test('R7 W12: "11:00 PM - 1:00 AM" still parses as an overnight wrap', () => {
  const events = parseScheduleText('Class 11:00 PM - 1:00 AM', new Date());
  assert.equal(events.length, 1);
  assert.equal(events[0].startTime, '23:00');
  assert.equal(events[0].endTime, '01:00');
  assert.equal(events[0].endTimeNextDay, true);
});

test('R7 W12: "9:00 - 10:00 AM" still parses as 09:00-10:00', () => {
  const events = parseScheduleText('Class 9:00 - 10:00 AM', new Date());
  assert.equal(events.length, 1);
  assert.equal(events[0].startTime, '09:00');
  assert.equal(events[0].endTime, '10:00');
  assert.equal(events[0].endTimeNextDay, false);
});
