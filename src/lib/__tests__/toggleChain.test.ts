import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeAlarmTimes } from '../alarmTimes';
import { toLocalIsoDate } from '../dates';
import {
  createToggleGuard,
  nextRepeatState,
  nextToggleState,
  rollbackToggle,
  shouldCancelPartialIds,
  shouldRollbackToggle,
  toggleOutcomeNeedsAlert,
} from '../toggleChain';
import type { ScheduleOutcome } from '../notifications';
import { newAlarm } from '../types';
import type { ScheduleEvent } from '../types';

function makeEvent(overrides: Partial<ScheduleEvent> = {}): ScheduleEvent {
  const first = newAlarm(120);
  const second = { ...newAlarm(60), enabled: false };
  const now = new Date();
  return {
    id: 'test-event',
    title: 'Test Event',
    date: toLocalIsoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)),
    startTime: '08:00',
    endTime: '10:00',
    location: '',
    repeatWeekdays: [],
    alarms: [first, second],
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

// W17: two different alarms on one event tapped fast must both land.
// Each toggle is computed from the latest state (the functional update
// App applies inside setEvents), never from the render snapshot both
// taps were computed against — applying both to the same snapshot
// loses the first toggle, which is exactly the bug.
test('two different alarms on one event tapped fast both land', () => {
  const event = makeEvent();
  const firstId = event.alarms[0].id;
  const secondId = event.alarms[1].id;

  // Same-snapshot application loses the first toggle — pin the bug so
  // the fix (folding through latest state) cannot regress to it.
  const staleFirst = nextToggleState(event, firstId, false).event;
  const staleSecond = nextToggleState(event, secondId, true).event;
  assert.equal(staleFirst.alarms[0].enabled, false);
  assert.equal(staleSecond.alarms[0].enabled, true);

  // Folding through the latest state lands both.
  let latest = event;
  latest = nextToggleState(latest, firstId, false).event;
  latest = nextToggleState(latest, secondId, true).event;
  assert.equal(latest.alarms[0].enabled, false);
  assert.equal(latest.alarms[1].enabled, true);
});

// S23: two taps before a re-render compute the same `next` from the
// rendered value — the second is a duplicate of the in-flight first
// tap, not a second toggle, so it must be dropped.
test('same-frame double-tap toggles once', () => {
  const guard = createToggleGuard();
  assert.equal(guard.claim('alarm-1', false), true);
  assert.equal(guard.claim('alarm-1', false), false);
  guard.release('alarm-1');
  assert.equal(guard.claim('alarm-1', false), true);
});

// A genuine second tap after a re-render flips the value, so a claim
// with a different `next` while one is in flight is allowed through.
test('a tap with a different value while one is in flight is allowed', () => {
  const guard = createToggleGuard();
  assert.equal(guard.claim('alarm-1', false), true);
  assert.equal(guard.claim('alarm-1', true), true);
  guard.release('alarm-1');
  assert.equal(guard.claim('alarm-1', false), true);
});

// S24: rolling back one failed toggle must restore only that alarm —
// a second toggle that already landed survives the rollback.
test('rollback restores only the failed toggle', () => {
  const event = makeEvent();
  const firstId = event.alarms[0].id;
  const secondId = event.alarms[1].id;
  let latest = nextToggleState(event, firstId, false).event;
  latest = nextToggleState(latest, secondId, true).event;
  assert.equal(latest.alarms[0].enabled, false);
  assert.equal(latest.alarms[1].enabled, true);

  const rolledBack = rollbackToggle(latest, firstId, true);
  assert.equal(rolledBack.alarms[0].enabled, true);
  assert.equal(rolledBack.alarms[1].enabled, true);
});

// S31: an unknown alarmId is a no-op — the helper reports it unknown
// so the caller persists and reschedules nothing.
test('unknown alarmId is a no-op', () => {
  const event = makeEvent();
  const { event: result, known } = nextToggleState(event, 'no-such-alarm', false);
  assert.equal(known, false);
  assert.deepEqual(result, event);
  assert.deepEqual(rollbackToggle(event, 'no-such-alarm', true), event);
});

// W9 (C2): a fast double-tap on the Repeats toggle must run exactly
// one reschedule — the second tap is a duplicate of the in-flight
// first tap, so the guard drops it and no second cancel+schedule pair
// can interleave and orphan ids.
test('fast double-tap on the Repeats toggle reschedules once', () => {
  const guard = createToggleGuard();
  const key = 'repeat:test-event';
  assert.equal(guard.claim(key, true), true);
  assert.equal(guard.claim(key, true), false);
  guard.release(key);
  assert.equal(guard.claim(key, true), true);
});

test('repeat toggle off clears the days; on keeps existing days or Mon & Wed', () => {
  const event = makeEvent({ repeatWeekdays: [1, 3, 5] });
  assert.deepEqual(nextRepeatState(event, false).days, []);
  assert.deepEqual(nextRepeatState(event, false).event.repeatWeekdays, []);
  assert.deepEqual(nextRepeatState(event, true).days, [1, 3, 5]);
  assert.deepEqual(nextRepeatState(makeEvent({ repeatWeekdays: [] }), true).days, [1, 3]);
});

// W33/S65 (C5): a denied or failed toggle-ON rolls back; a toggle-OFF
// never rolls back, and turning an alarm OFF while denied raises no
// alert — only turning one ON can fail to set.
test('scheduling failure rolls back a toggle-ON, never a toggle-OFF, and OFF raises no alert', () => {
  const denied: ScheduleOutcome = { status: 'denied', scheduled: 0, skippedPast: 0 };
  const failed: ScheduleOutcome = { status: 'failed', scheduled: 0, skippedPast: 0 };
  const ok: ScheduleOutcome = { status: 'ok', scheduled: 1, skippedPast: 0 };
  assert.equal(shouldRollbackToggle(denied, true), true);
  assert.equal(shouldRollbackToggle(failed, true), true);
  assert.equal(shouldRollbackToggle(ok, true), false);
  assert.equal(shouldRollbackToggle(denied, false), false);
  assert.equal(shouldRollbackToggle(failed, false), false);

  assert.equal(toggleOutcomeNeedsAlert(true, denied), true);
  assert.equal(toggleOutcomeNeedsAlert(true, failed), true);
  assert.equal(toggleOutcomeNeedsAlert(true, ok), false);
  assert.equal(toggleOutcomeNeedsAlert(false, denied), false);
  assert.equal(toggleOutcomeNeedsAlert(false, failed), false);
});

// W6 (R6): a rolled-back toggle-ON leaves partial OS ids behind when
// the schedule failed part-way — cancel exactly those ids, and only
// when something was actually scheduled.
test('partial ids are cancelled only on a failed toggle-ON with scheduled ids', () => {
  const failedSome: ScheduleOutcome = { status: 'failed', scheduled: 2, skippedPast: 0 };
  const failedNone: ScheduleOutcome = { status: 'failed', scheduled: 0, skippedPast: 0 };
  const ok: ScheduleOutcome = { status: 'ok', scheduled: 2, skippedPast: 0 };
  assert.equal(shouldCancelPartialIds(failedSome, true), true);
  assert.equal(shouldCancelPartialIds(failedNone, true), false);
  assert.equal(shouldCancelPartialIds(ok, true), false);
  assert.equal(shouldCancelPartialIds(failedSome, false), false);
});

// R7-W7: a failed map write leaves OS ids that were scheduled but never
// recorded — `scheduled` still reports 0 for them (only recorded ids
// count), but the outcome carries them as `unrecordedIds`, and that
// alone is enough to cancel them: the rollback must not need a
// nonzero `scheduled` to act.
test('shouldCancelPartialIds is true when only unrecorded ids exist', () => {
  const failedUnrecorded: ScheduleOutcome = {
    status: 'failed',
    scheduled: 0,
    skippedPast: 0,
    unrecordedIds: ['a', 'b'],
  };
  assert.equal(shouldCancelPartialIds(failedUnrecorded, true), true);
  // Still gated on a failed toggle-ON: a toggle-OFF never cancels, and
  // an ok outcome with unrecorded ids (which cannot happen) cancels
  // nothing either.
  assert.equal(shouldCancelPartialIds(failedUnrecorded, false), false);
  assert.equal(
    shouldCancelPartialIds({ status: 'ok', scheduled: 0, skippedPast: 0, unrecordedIds: ['a'] }, true),
    false,
  );
  assert.equal(
    shouldCancelPartialIds({ status: 'failed', scheduled: 0, skippedPast: 0, unrecordedIds: [] }, true),
    false,
  );
});

// W33 (C5, pinned here with the chain helpers): a denied toggle-ON
// rolls the alarm back to OFF, and the chip follows — no future alarm
// time remains, so the card reads unset.
test('denied toggle rolls back to OFF and the chip reads unset', () => {
  const singleAlarmEvent = makeEvent({ alarms: [{ ...newAlarm(60), enabled: false }] });
  const alarmId = singleAlarmEvent.alarms[0].id;
  const toggled = nextToggleState(singleAlarmEvent, alarmId, true).event;
  assert.equal(toggled.alarms[0].enabled, true);
  assert.equal(computeAlarmTimes(toggled, new Date()).length, 1);

  const rolledBack = rollbackToggle(toggled, alarmId, false);
  assert.equal(rolledBack.alarms[0].enabled, false);
  assert.equal(computeAlarmTimes(rolledBack, new Date()).length, 0);
});
