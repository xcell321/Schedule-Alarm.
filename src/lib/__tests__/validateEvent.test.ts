import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveEndTimeNextDay,
  durationWarning,
  fieldErrors,
  hasFutureOccurrence,
  isDateTimeUnchanged,
  isValidDateString,
  isValidTimeString,
  validateEventInput,
  validateStoredEvent,
} from '../validateEvent';
import { isEventStartFuture, isPastEvent } from '../alarmTimes';
import { addDaysIso, toLocalIsoDate } from '../dates';
import { hhmm } from '../../theme';
import { newAlarm, withAllAlarmsDisabled } from '../types';
import type { ScheduleEvent } from '../types';

/** A date `daysAhead` from today, computed from the test's `now` —
// never a fixed calendar date. */
function futureIso(daysAhead: number): string {
  const now = new Date();
  return toLocalIsoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysAhead));
}

function validStoredRow(): Record<string, unknown> {
  return {
    id: 'event-1',
    title: 'IAS 301 Lab',
    date: '2026-12-14',
    startTime: '08:00',
    endTime: '10:00',
    location: 'Lab 1',
    repeatWeekdays: [1, 3],
    alarms: [
      {
        id: 'alarm-1',
        offsetMinutes: 120,
        label: '2 hours before',
        enabled: true,
        ringtoneId: 'morning-bell',
        snoozeMinutes: 10,
      },
    ],
    createdAt: '2026-12-11T00:00:00.000Z',
  };
}

test('isValidDateString rejects a month/day that rolls over', () => {
  assert.equal(isValidDateString('2026-13-40'), false);
  assert.equal(isValidDateString('2026-02-30'), false);
  assert.equal(isValidDateString('2026-02-29'), false);
  assert.equal(isValidDateString('2024-02-29'), true);
});

test('isValidDateString requires strict YYYY-MM-DD and a real date', () => {
  assert.equal(isValidDateString('2026-12-11'), true);
  assert.equal(isValidDateString('2026-2-3'), false);
  assert.equal(isValidDateString('2026-12-1'), false);
  assert.equal(isValidDateString('2026/12/11'), false);
  assert.equal(isValidDateString(''), false);
  assert.equal(isValidDateString('not-a-date'), false);
});

test('isValidTimeString requires strict HH:MM in range', () => {
  assert.equal(isValidTimeString('08:00'), true);
  assert.equal(isValidTimeString('00:00'), true);
  assert.equal(isValidTimeString('23:59'), true);
  assert.equal(isValidTimeString('99:99'), false);
  assert.equal(isValidTimeString('25:00'), false);
  assert.equal(isValidTimeString('08:60'), false);
  assert.equal(isValidTimeString('8:00'), false);
  assert.equal(isValidTimeString(''), false);
});

test('validateEventInput accepts a late-night event whose end wraps past midnight', () => {
  assert.deepEqual(
    validateEventInput({
      title: 'Night Class',
      date: futureIso(3),
      startTime: '23:30',
      endTime: '00:30',
      endTimeNextDay: true,
    }),
    [],
  );
});

test('validateEventInput still rejects a bare 00:30 end without the next-day flag', () => {
  const errors = validateEventInput({
    title: 'Night Class',
    date: futureIso(3),
    startTime: '23:30',
    endTime: '00:30',
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /end/i);
});

test('validateStoredEvent keeps a stored late-night event flagged next-day', () => {
  const row = validStoredRow();
  row.startTime = '23:30';
  row.endTime = '00:30';
  row.endTimeNextDay = true;
  const result = validateStoredEvent(row);
  assert.notEqual(result, null);
  assert.equal((result as ScheduleEvent).endTimeNextDay, true);

  const unflagged = validStoredRow();
  unflagged.startTime = '23:30';
  unflagged.endTime = '00:30';
  assert.equal(validateStoredEvent(unflagged), null);
});

test('validateEventInput accepts a valid event', () => {
  assert.deepEqual(
    validateEventInput({
      title: 'IAS 301 Lab',
      date: futureIso(3),
      startTime: '08:00',
      endTime: '10:00',
    }),
    [],
  );
});

// S26: a past date is a field error at validation time — the user sees
// the hint before submitting, not only a submit-time Alert.
test('past date is flagged before submit', () => {
  const now = new Date();
  const yesterday = addDaysIso(toLocalIsoDate(now), -1);
  const errors = validateEventInput(
    { title: 'IAS 301 Lab', date: yesterday, startTime: '08:00', endTime: '10:00' },
    { now },
  );
  assert.ok(errors.some((e) => /already passed/i.test(e)));
});

// S26: a title-only edit of a past event is allowed — the date/time did
// not change, so the past-date rule does not refuse it.
test('title-only edit of a past event is allowed', () => {
  const now = new Date();
  const yesterday = addDaysIso(toLocalIsoDate(now), -1);
  const original = { date: yesterday, startTime: '08:00', endTime: '10:00' };
  const errors = validateEventInput(
    { title: 'IAS 301 Lab (renamed)', date: yesterday, startTime: '08:00', endTime: '10:00' },
    { now, original },
  );
  assert.ok(!errors.some((e) => /already passed/i.test(e)));

  // But moving the date to a different past date is still refused.
  const moved = validateEventInput(
    { title: 'IAS 301 Lab', date: addDaysIso(toLocalIsoDate(now), -2), startTime: '08:00', endTime: '10:00' },
    { now, original },
  );
  assert.ok(moved.some((e) => /already passed/i.test(e)));
});

test('isDateTimeUnchanged compares date, times, and the next-day flag', () => {
  const base = { date: '2026-12-14', startTime: '08:00', endTime: '10:00' };
  assert.equal(isDateTimeUnchanged(base, { ...base }), true);
  assert.equal(isDateTimeUnchanged(base, { ...base, date: '2026-12-15' }), false);
  assert.equal(isDateTimeUnchanged(base, { ...base, startTime: '09:00' }), false);
  assert.equal(
    isDateTimeUnchanged({ ...base, endTimeNextDay: true }, { ...base, endTimeNextDay: false }),
    false,
  );
});

// S27: an event whose start is still in the future but whose alarm
// ring times have all passed saves as a record — alarms off, no refusal.
test('future event with all alarm times past can be saved as a record', () => {
  const now = new Date();
  const lateTonight = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 0);
  const tomorrowIso = addDaysIso(toLocalIsoDate(lateTonight), 1);
  const event: ScheduleEvent = {
    id: 'test-event',
    title: 'Early Class',
    date: tomorrowIso,
    startTime: '08:00',
    endTime: '09:00',
    location: '',
    repeatWeekdays: [],
    alarms: [{ ...newAlarm(600), enabled: true }], // rings 22:00 tonight — past at 23:00
    createdAt: new Date().toISOString(),
  };
  assert.equal(isPastEvent(event, lateTonight), true);
  assert.equal(isEventStartFuture(event, lateTonight), true);

  const record = withAllAlarmsDisabled(event);
  assert.ok(record.alarms.every((a) => a.enabled === false));
  assert.equal(isPastEvent(record, lateTonight), false);
});

test('validateEventInput rejects end time at or before start time', () => {
  const errors = validateEventInput({
    title: 'IAS 301 Lab',
    date: futureIso(3),
    startTime: '08:00',
    endTime: '07:00',
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /end/i);
  assert.match(errors[0], /after/i);
  assert.deepEqual(
    validateEventInput({
      title: 'IAS 301 Lab',
      date: futureIso(3),
      startTime: '08:00',
      endTime: '08:00',
    }).length,
    1,
  );
});

test('validateEventInput reports blank title and invalid date/time', () => {
  const errors = validateEventInput({
    title: '   ',
    date: '2026-13-40',
    startTime: '25:00',
    endTime: '99:99',
  });
  assert.ok(errors.some((e) => /title/i.test(e)));
  assert.ok(errors.some((e) => /date/i.test(e)));
  assert.ok(errors.some((e) => /start/i.test(e)));
  assert.ok(errors.some((e) => /end/i.test(e)));
});

test('validateStoredEvent returns the row when it is well-formed', () => {
  const result = validateStoredEvent(validStoredRow());
  assert.notEqual(result, null);
  assert.equal((result as ScheduleEvent).title, 'IAS 301 Lab');
  assert.deepEqual((result as ScheduleEvent).repeatWeekdays, [1, 3]);
});

test('validateStoredEvent returns null for a row without an alarms array', () => {
  const row = validStoredRow();
  delete row.alarms;
  assert.equal(validateStoredEvent(row), null);
});

test('validateStoredEvent returns null for invalid date, times, repeat or alarm rows', () => {
  const badDate = validStoredRow();
  badDate.date = '2026-13-40';
  assert.equal(validateStoredEvent(badDate), null);

  const endBeforeStart = validStoredRow();
  endBeforeStart.endTime = '07:00';
  assert.equal(validateStoredEvent(endBeforeStart), null);

  const badRepeat = validStoredRow();
  badRepeat.repeatWeekdays = [7];
  assert.equal(validateStoredEvent(badRepeat), null);

  const badAlarm = validStoredRow();
  badAlarm.alarms = [{ id: 'alarm-1', offsetMinutes: '120' }];
  assert.equal(validateStoredEvent(badAlarm), null);

  const noId = validStoredRow();
  delete noId.id;
  assert.equal(validateStoredEvent(noId), null);

  const blankTitle = validStoredRow();
  blankTitle.title = '  ';
  assert.equal(validateStoredEvent(blankTitle), null);

  assert.equal(validateStoredEvent(null), null);
  assert.equal(validateStoredEvent('not an object'), null);
  assert.equal(validateStoredEvent([]), null);
});

// ---------------------------------------------------------------------------
// R5-E4 (S36, S37)
// ---------------------------------------------------------------------------

// S36: stored-alarm validation used to check type only — a negative or
// day-scale offset, an absurd snooze, or an unknown ringtone sailed
// through and was stored as a real alarm.
test('validateStoredEvent rejects out-of-range offsetMinutes (S36)', () => {
  for (const offset of [-999999, -1, 1441, 1e9]) {
    const row = validStoredRow();
    (row.alarms as Array<Record<string, unknown>>)[0].offsetMinutes = offset;
    assert.equal(validateStoredEvent(row), null, `offsetMinutes ${offset} must be rejected`);
  }
  for (const offset of [0, 120, 1440]) {
    const row = validStoredRow();
    (row.alarms as Array<Record<string, unknown>>)[0].offsetMinutes = offset;
    assert.notEqual(validateStoredEvent(row), null, `offsetMinutes ${offset} must be accepted`);
  }
  // Minutes are whole: a fractional offset is not a real alarm time.
  const fractional = validStoredRow();
  (fractional.alarms as Array<Record<string, unknown>>)[0].offsetMinutes = 120.5;
  assert.equal(validateStoredEvent(fractional), null);
});

test('validateStoredEvent rejects out-of-range snoozeMinutes (S36)', () => {
  for (const snooze of [-1, 121, 1e9]) {
    const row = validStoredRow();
    (row.alarms as Array<Record<string, unknown>>)[0].snoozeMinutes = snooze;
    assert.equal(validateStoredEvent(row), null, `snoozeMinutes ${snooze} must be rejected`);
  }
  for (const snooze of [0, 10, 120]) {
    const row = validStoredRow();
    (row.alarms as Array<Record<string, unknown>>)[0].snoozeMinutes = snooze;
    assert.notEqual(validateStoredEvent(row), null, `snoozeMinutes ${snooze} must be accepted`);
  }
});

test('validateStoredEvent rejects an unknown ringtoneId (S36)', () => {
  const row = validStoredRow();
  (row.alarms as Array<Record<string, unknown>>)[0].ringtoneId = 'no-such-tone';
  assert.equal(validateStoredEvent(row), null);

  for (const id of ['morning-bell', 'gentle-chime', 'sunrise', 'loud-beep']) {
    const known = validStoredRow();
    (known.alarms as Array<Record<string, unknown>>)[0].ringtoneId = id;
    assert.notEqual(validateStoredEvent(known), null, `ringtoneId ${id} must be accepted`);
  }
});

// S37: the form validator covered dates and times only — a bad repeat
// day, an over-long title/location, or a broken alarm passed straight
// through to the save.
test('validateEventInput rejects bad repeat days and over-long titles/locations (S37)', () => {
  const base = {
    title: 'IAS 301 Lab',
    date: futureIso(3),
    startTime: '08:00',
    endTime: '10:00',
  };
  for (const repeatWeekdays of [[7], [-1], [1.5], [1, 1]]) {
    const errors = validateEventInput({ ...base, repeatWeekdays });
    assert.ok(errors.length > 0, `repeatWeekdays ${JSON.stringify(repeatWeekdays)} must be rejected`);
  }
  assert.deepEqual(validateEventInput({ ...base, repeatWeekdays: [1, 3] }), []);
  assert.deepEqual(validateEventInput({ ...base, repeatWeekdays: [] }), []);

  const longTitle = validateEventInput({ ...base, title: 'x'.repeat(101) });
  assert.ok(longTitle.some((e) => /title/i.test(e) && /at most/i.test(e)));
  const longLocation = validateEventInput({ ...base, location: 'x'.repeat(101) });
  assert.ok(longLocation.some((e) => /location/i.test(e) && /at most/i.test(e)));
  assert.deepEqual(
    validateEventInput({ ...base, title: 'x'.repeat(100), location: 'y'.repeat(100) }),
    [],
  );

  const badOffset = validateEventInput({ ...base, alarms: [{ ...newAlarm(120), offsetMinutes: -999999 }] });
  assert.ok(badOffset.length > 0);
  const badTone = validateEventInput({ ...base, alarms: [{ ...newAlarm(120), ringtoneId: 'no-such-tone' }] });
  assert.ok(badTone.length > 0);
  assert.deepEqual(validateEventInput({ ...base, alarms: [newAlarm(120)] }), []);
});

// ---------------------------------------------------------------------------
// R6 W1: the past-date check allows recurring events whose next
// occurrence is future.
// ---------------------------------------------------------------------------

// R6 W1 (a): live repro — a repeating event whose start time today
// already passed, with a repeat weekday 2 days ahead, is NOT refused.
test('R6 W1: repeating event with a future occurrence is not refused', () => {
  const now = new Date();
  const todayIso = toLocalIsoDate(now);
  const start = new Date(now.getTime() - 90 * 60 * 1000); // 1.5 h ago
  const futureDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2).getDay();
  const input = {
    title: 'Morning Class',
    date: todayIso,
    startTime: hhmm(start),
    endTime: hhmm(new Date(now.getTime() + 60 * 60 * 1000)),
    repeatWeekdays: [futureDay],
  };
  assert.equal(hasFutureOccurrence(input, now), true);
  assert.equal(fieldErrors(input, { now }).date, undefined);
});

// R6 W1 (b): edit case — stored start date 10 days ago, start time
// moved 30 min, repeat days include a future weekday → no refusal.
test('R6 W1: edit of a stored repeating event with a future occurrence is not refused', () => {
  const now = new Date();
  const todayIso = toLocalIsoDate(now);
  const storedIso = addDaysIso(todayIso, -10);
  const futureDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2).getDay();
  const original = { date: storedIso, startTime: '08:00', endTime: '10:00' };
  const errors = fieldErrors(
    {
      title: 'Morning Class',
      date: storedIso,
      startTime: '08:30',
      endTime: '10:00',
      repeatWeekdays: [futureDay],
    },
    { now, original },
  );
  assert.equal(errors.date, undefined);
});

// R6 W1 (c): a non-repeating event whose start already passed is
// still refused, with the same message as before.
test('R6 W1: non-repeating event with a past start is still refused', () => {
  const now = new Date();
  const todayIso = toLocalIsoDate(now);
  const start = new Date(now.getTime() - 60 * 60 * 1000); // 1 h ago
  const input = {
    title: 'Morning Class',
    date: todayIso,
    startTime: hhmm(start),
    endTime: hhmm(new Date(now.getTime() + 60 * 60 * 1000)),
  };
  assert.equal(hasFutureOccurrence(input, now), false);
  assert.equal(
    fieldErrors(input, { now }).date,
    'This event already passed — pick a future date or time.',
  );
});

// R6 W1 (d): repeat days all in the past this week recur next week,
// so the event still has a future occurrence.
test('R6 W1: repeat days in the past this week still recur next week', () => {
  const now = new Date();
  const todayIso = toLocalIsoDate(now);
  const start = new Date(now.getTime() - 90 * 60 * 1000); // 1.5 h ago
  // The weekday 2 days ago recurs 5 days from now — inside the scan.
  const pastDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2).getDay();
  const input = {
    title: 'Morning Class',
    date: todayIso,
    startTime: hhmm(start),
    endTime: hhmm(new Date(now.getTime() + 60 * 60 * 1000)),
    repeatWeekdays: [pastDay],
  };
  assert.equal(hasFutureOccurrence(input, now), true);
  assert.equal(fieldErrors(input, { now }).date, undefined);
});

// R6 W1 (e): agreement — a repeating event with an enabled alarm that
// validation allows is also not `isPastEvent`, including the
// large-offset case (00:30 start, 2 h offset → ring 22:30 the day
// before the occurrence).
test('R6 W1: an allowed repeating event with an enabled alarm is not past', () => {
  const now = new Date();
  const todayIso = toLocalIsoDate(now);
  const start = new Date(now.getTime() - 90 * 60 * 1000); // 1.5 h ago
  const futureDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2).getDay();
  const event: ScheduleEvent = {
    id: 'test-event',
    title: 'Morning Class',
    date: todayIso,
    startTime: hhmm(start),
    endTime: hhmm(new Date(now.getTime() + 60 * 60 * 1000)),
    location: '',
    repeatWeekdays: [futureDay],
    alarms: [{ ...newAlarm(120), enabled: true }],
    createdAt: new Date().toISOString(),
  };
  assert.equal(fieldErrors(event, { now }).date, undefined);
  assert.equal(isPastEvent(event, now), false);

  const lateNight: ScheduleEvent = {
    ...event,
    startTime: '00:30',
    endTime: '01:30',
  };
  assert.equal(fieldErrors(lateNight, { now }).date, undefined);
  assert.equal(isPastEvent(lateNight, now), false);
});

// R6 W1 (f): a title-only edit of a past event is still allowed via
// the existing exemption.
test('R6 W1: title-only edit of a past event is still allowed', () => {
  const now = new Date();
  const yesterday = addDaysIso(toLocalIsoDate(now), -1);
  const original = { date: yesterday, startTime: '08:00', endTime: '10:00' };
  const errors = fieldErrors(
    { title: 'Morning Class (renamed)', date: yesterday, startTime: '08:00', endTime: '10:00' },
    { now, original },
  );
  assert.equal(errors.date, undefined);
});

// ---------------------------------------------------------------------------
// R6 W8: `endTimeNextDay` is derived from the edited times, never
// carried from the original event.
// ---------------------------------------------------------------------------

test('R6 W8: deriveEndTimeNextDay is true when the end wraps past midnight', () => {
  assert.equal(deriveEndTimeNextDay('08:00', '00:30'), true);
  assert.equal(deriveEndTimeNextDay('23:30', '00:30'), true);
});

test('R6 W8: deriveEndTimeNextDay is false for a same-day end', () => {
  assert.equal(deriveEndTimeNextDay('08:00', '09:00'), false);
});

test('R6 W8: deriveEndTimeNextDay is false for equal times — not a wrap', () => {
  assert.equal(deriveEndTimeNextDay('08:00', '08:00'), false);
});

test('R6 W8: an 08:00–00:30 edit validates with the derived flag', () => {
  const errors = fieldErrors({
    title: 'Night Class',
    date: futureIso(3),
    startTime: '08:00',
    endTime: '00:30',
    endTimeNextDay: deriveEndTimeNextDay('08:00', '00:30'),
  });
  assert.deepEqual(errors, {});
});

test('R6 W8: title-only edit of a stored late-night event still passes the exemption', () => {
  const now = new Date();
  const yesterday = addDaysIso(toLocalIsoDate(now), -1);
  const original = { date: yesterday, startTime: '23:30', endTime: '00:30', endTimeNextDay: true };
  // The derived flag equals the stored flag, so the date/time are
  // unchanged and the past-date rule is skipped.
  assert.equal(deriveEndTimeNextDay('23:30', '00:30'), true);
  const errors = fieldErrors(
    {
      title: 'Night Class (renamed)',
      date: yesterday,
      startTime: '23:30',
      endTime: '00:30',
      endTimeNextDay: deriveEndTimeNextDay('23:30', '00:30'),
    },
    { now, original },
  );
  assert.equal(errors.date, undefined);
});

// ---------------------------------------------------------------------------
// R7 W1: the scan covers today..today+7, so a once-a-week class whose
// own day already passed this week is found at its next occurrence.
// ---------------------------------------------------------------------------

/** The Friday of the week `from` falls in, at 09:30 — after an 08:00
 * class start, so today's occurrence already passed. Derived from the
 * passed-in date, never a literal calendar date. */
function fridayAfterClassStart(from: Date): Date {
  const daysToFriday = (5 - from.getDay() + 7) % 7;
  return new Date(from.getFullYear(), from.getMonth(), from.getDate() + daysToFriday, 9, 30);
}

test('hasFutureOccurrence finds the next occurrence exactly 7 days out', () => {
  const now = fridayAfterClassStart(new Date());
  const fridayIso = toLocalIsoDate(now);
  const input = {
    title: 'Friday Class',
    date: fridayIso,
    startTime: '08:00',
    endTime: '09:00',
    repeatWeekdays: [5],
  };
  // Today's 08:00 occurrence already passed; the next one is exactly
  // 7 days out — inside the window, so the event is not past.
  assert.equal(hasFutureOccurrence(input, now), true);
  assert.equal(fieldErrors(input, { now }).date, undefined);
});

test('hasFutureOccurrence still returns false for a non-repeating event whose start passed', () => {
  const now = fridayAfterClassStart(new Date());
  const fridayIso = toLocalIsoDate(now);
  const input = {
    title: 'Friday Class',
    date: fridayIso,
    startTime: '08:00',
    endTime: '09:00',
  };
  assert.equal(hasFutureOccurrence(input, now), false);
  assert.equal(
    fieldErrors(input, { now }).date,
    'This event already passed — pick a future date or time.',
  );
});

// ---------------------------------------------------------------------------
// R7 W5: a duration sanity warning — an event over 12 hours long is
// almost certainly a mistyped start or end time. Warns only, never
// blocks a save.
// ---------------------------------------------------------------------------

test('durationWarning flags a 16.5-hour stretch', () => {
  assert.equal(
    durationWarning('08:00', '00:30', true),
    'This event is over 12 hours long — check the start and end times.',
  );
});

test('durationWarning passes a normal night class', () => {
  assert.equal(durationWarning('23:30', '00:30', true), null);
});

test('durationWarning passes a 12-hour event exactly', () => {
  assert.equal(durationWarning('08:00', '20:00', false), null);
});
