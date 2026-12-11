import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidDateString,
  isValidTimeString,
  validateEventInput,
  validateStoredEvent,
} from '../validateEvent';
import type { ScheduleEvent } from '../types';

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

test('validateEventInput accepts a valid event', () => {
  assert.deepEqual(
    validateEventInput({
      title: 'IAS 301 Lab',
      date: '2026-12-14',
      startTime: '08:00',
      endTime: '10:00',
    }),
    [],
  );
});

test('validateEventInput rejects end time at or before start time', () => {
  const errors = validateEventInput({
    title: 'IAS 301 Lab',
    date: '2026-12-14',
    startTime: '08:00',
    endTime: '07:00',
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /end/i);
  assert.match(errors[0], /after/i);
  assert.deepEqual(
    validateEventInput({
      title: 'IAS 301 Lab',
      date: '2026-12-14',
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
