import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findOrphanIds, planReconciliation, sanitizeIdMap, summarisePartialFailure, summariseScheduling, unrecordedPartialCount, withPartialEventIds } from '../notifications';
import { addDaysIso, toLocalIsoDate } from '../dates';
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

// R4-W3: granted with nothing scheduled, nothing skipped-past, but 1
// wholly past event is failed — nothing can ring, so 'ok' would lie.
test('summariseScheduling granted with 0 scheduled, 0 skipped-past and 1 pastEvent is failed', () => {
  const outcome = summariseScheduling({ granted: true, scheduled: 0, skippedPast: 0, pastEvents: 1 });
  assert.deepEqual(outcome, { status: 'failed', scheduled: 0, skippedPast: 0 });
});

// R4-W3: granted with nothing scheduled, nothing skipped-past and 0
// past events stays ok — the all-alarms-disabled case is not a failure.
test('summariseScheduling granted with 0 scheduled, 0 skipped-past and 0 pastEvents is ok', () => {
  const outcome = summariseScheduling({ granted: true, scheduled: 0, skippedPast: 0, pastEvents: 0 });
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
  assert.deepEqual(plan, { wanted: 1, scheduled: 1, skippedPast: 0, pastEvents: 0 });
});

// B2/B3 (pure reconcile-plan): the same alarm after its time is wanted
// but skipped-past, not scheduled.
test('planReconciliation counts a past alarm as skipped-past, not scheduled', () => {
  const now = new Date(2026, 11, 11, 7, 0);
  const plan = planReconciliation([makeEvent()], now);
  assert.deepEqual(plan, { wanted: 1, scheduled: 0, skippedPast: 1, pastEvents: 0 });
});

// R4-W3: a wholly past one-off event counts as 1 pastEvent — the plan
// must say so, so reconcile can report 'failed' instead of silent 'ok'.
test('planReconciliation counts a wholly past one-off event as pastEvents 1', () => {
  const now = new Date(2026, 11, 11, 7, 0);
  const plan = planReconciliation(
    [makeEvent({ date: addDaysIso(toLocalIsoDate(now), -1) })],
    now,
  );
  assert.deepEqual(plan, { wanted: 0, scheduled: 0, skippedPast: 0, pastEvents: 1 });
});

// R4-W3: an event with all alarms disabled is off, not past — it counts
// 0 pastEvents even when its date is past.
test('planReconciliation counts 0 pastEvents for an event with all alarms disabled', () => {
  const now = new Date(2026, 11, 11, 7, 0);
  const plan = planReconciliation(
    [makeEvent({ date: addDaysIso(toLocalIsoDate(now), -1), alarms: [] })],
    now,
  );
  assert.deepEqual(plan, { wanted: 0, scheduled: 0, skippedPast: 0, pastEvents: 0 });
});

// The plan covers the forward window only: a wholly past one-off event
// wants nothing from this window, so nothing is skipped or scheduled.
test('planReconciliation wants nothing from a wholly past one-off event', () => {
  const now = new Date(2026, 11, 11, 7, 0);
  const plan = planReconciliation([makeEvent({ date: '2026-12-10' })], now);
  assert.deepEqual(plan, { wanted: 0, scheduled: 0, skippedPast: 0, pastEvents: 1 });
});

// B1/B2 (pure reconcile-plan): a repeating event expands into the whole
// 28-day window — Mon/Wed from Dec 14 to Jan 8 is 8 occurrences.
test('planReconciliation expands a repeating event across the window', () => {
  const now = new Date(2026, 11, 11, 5, 0);
  const plan = planReconciliation(
    [makeEvent({ date: '2026-12-11', repeatWeekdays: [1, 3] })],
    now,
  );
  assert.deepEqual(plan, { wanted: 8, scheduled: 8, skippedPast: 0, pastEvents: 0 });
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

// R4-W1: the in-flight event's partial ids are merged into the map — a
// throw on the 2nd alarm of an event must not lose the 1st id.
test('withPartialEventIds includes the in-flight event\'s partial ids', () => {
  assert.deepEqual(withPartialEventIds({ done: ['a'] }, 'mid', ['b', 'c']), {
    done: ['a'],
    mid: ['b', 'c'],
  });
});

// R4-W1: with no partial ids there is nothing to record, so the map is
// left unchanged.
test('withPartialEventIds leaves the map unchanged for empty ids', () => {
  assert.deepEqual(withPartialEventIds({ done: ['a'] }, 'mid', []), { done: ['a'] });
});

// R4-W1 catch: a mid-event throw leaves the in-flight event out of the
// fresh map, so its partial ids were never counted — add them once.
test('unrecordedPartialCount counts the in-flight ids when the event is not yet in the map', () => {
  assert.equal(unrecordedPartialCount({ done: ['a'] }, 'mid', ['b', 'c']), 2);
});

// R4-W1 catch: a throw at the final writeIdMap (or the !mapOk throw)
// happens AFTER the loop already counted every event's ids — the last
// event's ids must NOT be counted a second time.
test('unrecordedPartialCount counts 0 when the in-flight event is already in the map', () => {
  assert.equal(unrecordedPartialCount({ done: ['a'], mid: ['b', 'c'] }, 'mid', ['b', 'c']), 0);
});

// R4-W1 catch: no in-flight event means nothing to add.
test('unrecordedPartialCount counts 0 with no in-flight event', () => {
  assert.equal(unrecordedPartialCount({ done: ['a'] }, null, ['b', 'c']), 0);
});

// R4-W1 catch: empty in-flight ids add nothing, even mid-event.
test('unrecordedPartialCount counts 0 for empty in-flight ids', () => {
  assert.equal(unrecordedPartialCount({ done: ['a'] }, 'mid', []), 0);
});

// R4-W5: an OS id with no record in the map is an orphan — it must be
// cancelled by reconcile, not re-adopted.
test('findOrphanIds returns OS ids missing from the map', () => {
  assert.deepEqual(findOrphanIds(['a', 'x', 'b'], { ev: ['a', 'b'] }), ['x']);
});

// R4-W5: every OS id known to the map is legitimate — nothing to heal.
test('findOrphanIds returns [] when every OS id is known', () => {
  assert.deepEqual(findOrphanIds(['a'], { ev: ['a'] }), []);
});

// R4-W5: with an empty map every OS id is an orphan.
test('findOrphanIds returns every OS id when the map is empty', () => {
  assert.deepEqual(findOrphanIds(['a', 'b'], {}), ['a', 'b']);
});
