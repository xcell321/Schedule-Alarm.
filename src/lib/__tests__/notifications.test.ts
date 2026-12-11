import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planReconciliation, sanitizeIdMap, summarisePartialFailure, summariseScheduling } from '../notifications';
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

// R3-W15: granted but nothing schedulable — every wanted alarm already
// passed — is failed, not ok: the event saved but will never ring.
test('summariseScheduling granted with 0 scheduled and 2 skipped-past is failed', () => {
  const outcome = summariseScheduling({ granted: true, scheduled: 0, skippedPast: 2 });
  assert.deepEqual(outcome, { status: 'failed', scheduled: 0, skippedPast: 2 });
});

// R3-W15: granted with nothing scheduled and nothing skipped is ok — all
// alarms disabled means nothing was wanted, so nothing is wrong.
test('summariseScheduling granted with 0 scheduled and 0 skipped-past is ok', () => {
  const outcome = summariseScheduling({ granted: true, scheduled: 0, skippedPast: 0 });
  assert.deepEqual(outcome, { status: 'ok', scheduled: 0, skippedPast: 0 });
});

// R3-W15: granted with 1 scheduled and 1 skipped-past is ok — at least
// one alarm will ring.
test('summariseScheduling granted with 1 scheduled and 1 skipped-past is ok', () => {
  const outcome = summariseScheduling({ granted: true, scheduled: 1, skippedPast: 1 });
  assert.deepEqual(outcome, { status: 'ok', scheduled: 1, skippedPast: 1 });
});

// R3-W15: denial still beats the nothing-schedulable rule.
test('summariseScheduling denied with 0 scheduled and 2 skipped-past is denied', () => {
  const outcome = summariseScheduling({ granted: false, scheduled: 0, skippedPast: 2 });
  assert.deepEqual(outcome, { status: 'denied', scheduled: 0, skippedPast: 2 });
});

// R3-W15: an error is still failed with scheduled 0, unchanged.
test('summariseScheduling granted with an exception and 2 scheduled is failed with scheduled 0', () => {
  const outcome = summariseScheduling({
    granted: true,
    scheduled: 2,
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

// R3-W5: a partial failure reports the ids actually recorded, not zero:
// 2 recorded ids before the throw are trustworthy, so scheduled is 2.
test('summarisePartialFailure reports 2 recorded ids as failed with scheduled 2', () => {
  const outcome = summarisePartialFailure({ granted: true, scheduled: 2, skippedPast: 0 });
  assert.deepEqual(outcome, { status: 'failed', scheduled: 2, skippedPast: 0 });
});

// R3-W5: with nothing recorded before the throw, scheduled is 0.
test('summarisePartialFailure reports 0 recorded ids as failed with scheduled 0', () => {
  const outcome = summarisePartialFailure({ granted: true, scheduled: 0, skippedPast: 1 });
  assert.deepEqual(outcome, { status: 'failed', scheduled: 0, skippedPast: 1 });
});

// R3-W5: skippedPast passes through unchanged on a partial failure.
test('summarisePartialFailure passes skippedPast through unchanged', () => {
  const outcome = summarisePartialFailure({ granted: true, scheduled: 1, skippedPast: 3 });
  assert.deepEqual(outcome, { status: 'failed', scheduled: 1, skippedPast: 3 });
});

// R3-W13: an array as the whole map is not a record, so it sanitizes to {}.
test('sanitizeIdMap returns {} for an array as the whole map', () => {
  assert.deepEqual(sanitizeIdMap(['a', 'b']), {});
});

// R3-W13: a number value is dropped, while a valid sibling entry is kept.
test('sanitizeIdMap drops a number value and keeps a valid sibling entry', () => {
  assert.deepEqual(sanitizeIdMap({ good: ['id-1'], bad: 42 }), { good: ['id-1'] });
});

// R3-W13: a non-string id inside an array is dropped, the rest kept.
test('sanitizeIdMap drops a non-string id inside an array', () => {
  assert.deepEqual(sanitizeIdMap({ ev: ['id-1', 7, 'id-2'] }), { ev: ['id-1', 'id-2'] });
});

// R3-W13: an empty-string id is dropped.
test('sanitizeIdMap drops an empty-string id', () => {
  assert.deepEqual(sanitizeIdMap({ ev: ['id-1', ''] }), { ev: ['id-1'] });
});

// R3-W13: a valid map passes through unchanged.
test('sanitizeIdMap keeps a valid map unchanged', () => {
  const map = { ev1: ['a', 'b'], ev2: ['c'] };
  assert.deepEqual(sanitizeIdMap(map), map);
});

// R3-W13: null sanitizes to {}.
test('sanitizeIdMap returns {} for null', () => {
  assert.deepEqual(sanitizeIdMap(null), {});
});

// R3-W13: a non-record (a string) sanitizes to {}.
test('sanitizeIdMap returns {} for a non-record', () => {
  assert.deepEqual(sanitizeIdMap('not a map'), {});
});
