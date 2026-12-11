import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeAlarmTimes } from '../alarmTimes';
import { alarmLabel, newAlarm } from '../types';
import type { ScheduleEvent } from '../types';

function makeEvent(overrides: Partial<ScheduleEvent> = {}): ScheduleEvent {
  return {
    id: 'test-event',
    title: 'Test Event',
    date: '2026-12-11',
    startTime: '08:00',
    endTime: '10:00',
    location: '',
    repeatWeekdays: [],
    alarms: [newAlarm(120)],
    createdAt: '2026-12-11T00:00:00.000Z',
    ...overrides,
  };
}

test('2h before 8:00 AM is 6:00 AM the same day', () => {
  const times = computeAlarmTimes(makeEvent());
  assert.equal(times.length, 1);
  assert.equal(times[0].at.getFullYear(), 2026);
  assert.equal(times[0].at.getMonth(), 11);
  assert.equal(times[0].at.getDate(), 11);
  assert.equal(times[0].at.getHours(), 6);
  assert.equal(times[0].at.getMinutes(), 0);
});

test('2h before 1:00 AM is 11:00 PM the previous day', () => {
  const times = computeAlarmTimes(makeEvent({ startTime: '01:00', endTime: '02:00' }));
  assert.equal(times.length, 1);
  assert.equal(times[0].at.getFullYear(), 2026);
  assert.equal(times[0].at.getMonth(), 11);
  assert.equal(times[0].at.getDate(), 10);
  assert.equal(times[0].at.getHours(), 23);
  assert.equal(times[0].at.getMinutes(), 0);
});

test('disabled alarms are skipped and results are earliest-first', () => {
  const alarm30 = newAlarm(30);
  const alarm120 = newAlarm(120);
  const disabled = newAlarm(60);
  disabled.enabled = false;
  const times = computeAlarmTimes(makeEvent({ alarms: [alarm30, alarm120, disabled] }));
  assert.equal(times.length, 2);
  assert.equal(times[0].alarm.offsetMinutes, 120); // 6:00 AM first
  assert.equal(times[1].alarm.offsetMinutes, 30); // 7:30 AM second
});

test('alarmLabel', () => {
  assert.equal(alarmLabel(30), '30 minutes before');
  assert.equal(alarmLabel(60), '1 hour before');
  assert.equal(alarmLabel(90), '1.5 hours before');
  assert.equal(alarmLabel(120), '2 hours before');
  assert.equal(alarmLabel(180), '3 hours before');
});
