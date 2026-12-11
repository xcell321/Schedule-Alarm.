import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planReconciliation, summariseScheduling } from '../notifications';
import { newAlarm } from '../types';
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

// B3: a denied permission is reported as denied, never as silent success.
// Nothing was scheduled, even if the caller passed a nonzero count.
test('summariseScheduling with denied permission is denied with scheduled 0', () => {
  const outcome = summariseScheduling({ granted: false, scheduled: 2, skippedPast: 1 });
  assert.deepEqual(outcome, { status: 'denied', scheduled: 0, skippedPast: 1 });
});

// B3: granted + 2 scheduled + 1 skipped-past is reported exactly as counted.
test('summariseScheduling granted with 2 scheduled and 1 skipped-past is ok', () => {
  const outcome = summariseScheduling({ granted: true, scheduled: 2, skippedPast: 1 });
  assert.deepEqual(outcome, { status: 'ok', scheduled: 2, skippedPast: 1 });
});

// B3: an exception is reported as failed with scheduled 0, never swallowed.
test('summariseScheduling granted with an exception is failed with scheduled 0', () => {
  const outcome = summariseScheduling({
    granted: true,
    scheduled: 2,
    skippedPast: 1,
    error: new Error('boom'),
  });
  assert.deepEqual(outcome, { status: 'failed', scheduled: 0, skippedPast: 1 });
});

// An error beats a denial: the caller must retry, not go change settings.
test('summariseScheduling with an exception is failed even when not granted', () => {
  const outcome = summariseScheduling({
    granted: false,
    scheduled: 0,
    skippedPast: 0,
    error: new Error('boom'),
  });
  assert.deepEqual(outcome, { status: 'failed', scheduled: 0, skippedPast: 0 });
});

// B2 (pure reconcile-plan): one future alarm is wanted and scheduled.
test('planReconciliation counts a future alarm as wanted and scheduled', () => {
  const now = new Date(2026, 11, 11, 5, 0);
  const plan = planReconciliation([makeEvent()], now);
  assert.deepEqual(plan, { wanted: 1, scheduled: 1, skippedPast: 0 });
});

// B2/B3 (pure reconcile-plan): the same alarm after its time is wanted
// but skipped-past, not scheduled.
test('planReconciliation counts a past alarm as skipped-past, not scheduled', () => {
  const now = new Date(2026, 11, 11, 7, 0);
  const plan = planReconciliation([makeEvent()], now);
  assert.deepEqual(plan, { wanted: 1, scheduled: 0, skippedPast: 1 });
});

// The plan covers the forward window only: a wholly past one-off event
// wants nothing from this window, so nothing is skipped or scheduled.
test('planReconciliation wants nothing from a wholly past one-off event', () => {
  const now = new Date(2026, 11, 11, 7, 0);
  const plan = planReconciliation([makeEvent({ date: '2026-12-10' })], now);
  assert.deepEqual(plan, { wanted: 0, scheduled: 0, skippedPast: 0 });
});

// B1/B2 (pure reconcile-plan): a repeating event expands into the whole
// 28-day window — Mon/Wed from Dec 14 to Jan 8 is 8 occurrences.
test('planReconciliation expands a repeating event across the window', () => {
  const now = new Date(2026, 11, 11, 5, 0);
  const plan = planReconciliation(
    [makeEvent({ date: '2026-12-11', repeatWeekdays: [1, 3] })],
    now,
  );
  assert.deepEqual(plan, { wanted: 8, scheduled: 8, skippedPast: 0 });
});
