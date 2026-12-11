import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDateLong, formatTime12h, parseScheduleText } from '../parseSchedule';

const BASE = new Date(2026, 11, 11); // Fri, Dec 11, 2026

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
  const slash = parseScheduleText('Quiz 12/14/2026 9:00 AM', BASE);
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
