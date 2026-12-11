import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newAlarm, withAlarmToggled } from '../types';
import type { ScheduleEvent } from '../types';

function makeEvent(overrides: Partial<ScheduleEvent> = {}): ScheduleEvent {
  const first = newAlarm(120);
  const second = { ...newAlarm(60), enabled: false };
  return {
    id: 'test-event',
    title: 'Test Event',
    date: '2026-12-11',
    startTime: '08:00',
    endTime: '10:00',
    location: '',
    repeatWeekdays: [],
    alarms: [first, second],
    createdAt: '2026-12-11T00:00:00.000Z',
    ...overrides,
  };
}

test('next: false on an enabled alarm disables exactly that alarm', () => {
  const event = makeEvent();
  const result = withAlarmToggled(event, event.alarms[0].id, false);
  assert.equal(result.alarms[0].enabled, false);
});

test('next: true on a disabled alarm enables it', () => {
  const event = makeEvent();
  const result = withAlarmToggled(event, event.alarms[1].id, true);
  assert.equal(result.alarms[1].enabled, true);
});

test('the value is set to next even when next equals the current value', () => {
  const event = makeEvent();
  const enabledAgain = withAlarmToggled(event, event.alarms[0].id, true);
  assert.equal(enabledAgain.alarms[0].enabled, true);
  const disabledAgain = withAlarmToggled(event, event.alarms[1].id, false);
  assert.equal(disabledAgain.alarms[1].enabled, false);
});

test('other alarms are untouched', () => {
  const event = makeEvent();
  const result = withAlarmToggled(event, event.alarms[0].id, false);
  assert.deepEqual(result.alarms[1], event.alarms[1]);
  assert.equal(result.alarms.length, event.alarms.length);
});

test('unknown alarmId returns the event unchanged', () => {
  const event = makeEvent();
  const result = withAlarmToggled(event, 'no-such-alarm', false);
  assert.deepEqual(result, event);
});

test('double-tap compose: OFF then ON with threaded next values returns the original state', () => {
  const event = makeEvent();
  const off = withAlarmToggled(event, event.alarms[0].id, false);
  assert.equal(off.alarms[0].enabled, false);
  const on = withAlarmToggled(off, off.alarms[0].id, true);
  assert.equal(on.alarms[0].enabled, true);
  assert.deepEqual(on, event);
});
