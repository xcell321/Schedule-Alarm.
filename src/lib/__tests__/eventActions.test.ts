import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deleteEventThenCancel, resolveSeedSave, shouldRollbackSave } from '../eventActions';
import type { ScheduleOutcome } from '../notifications';
import { newAlarm } from '../types';
import type { ScheduleEvent } from '../types';

function makeEvent(): ScheduleEvent {
  const now = new Date();
  return {
    id: 'test-event',
    title: 'Test Event',
    date: '2026-12-14',
    startTime: '08:00',
    endTime: '10:00',
    location: '',
    repeatWeekdays: [],
    alarms: [newAlarm(120)],
    createdAt: new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString(),
  };
}

// W30: a failing delete must NOT cancel the alarms — the event is still
// there, so its alarms must keep ringing.
test('delete persists before cancelling', async () => {
  let cancelCalls = 0;
  const deleted = await deleteEventThenCancel(makeEvent(), {
    deleteEvent: async () => false,
    cancelEventAlarms: async () => {
      cancelCalls += 1;
    },
  });
  assert.equal(deleted, false);
  assert.equal(cancelCalls, 0);
});

test('delete cancels alarms only after it returns true', async () => {
  const event = makeEvent();
  const cancelled: ScheduleEvent[] = [];
  const deleted = await deleteEventThenCancel(event, {
    deleteEvent: async (id) => {
      assert.equal(id, event.id);
      return true;
    },
    cancelEventAlarms: async (e) => {
      cancelled.push(e);
    },
  });
  assert.equal(deleted, true);
  assert.deepEqual(cancelled, [event]);
});

// W29: a failing first-run seed save must be reported, not presented
// as a saved schedule.
test('seed save failure is reported', () => {
  const seeds = [makeEvent()];
  assert.equal(resolveSeedSave(seeds, false), null);
  assert.deepEqual(resolveSeedSave(seeds, true), seeds);
});

// W7 (R6): a save whose scheduling failed or was denied must roll
// back to alarms OFF instead of claiming success — only a clean
// schedule keeps the saved alarms.
test('failed or denied scheduling rolls back the save', () => {
  const failed: ScheduleOutcome = { status: 'failed', scheduled: 0, skippedPast: 0 };
  const denied: ScheduleOutcome = { status: 'denied', scheduled: 0, skippedPast: 0 };
  const ok: ScheduleOutcome = { status: 'ok', scheduled: 1, skippedPast: 0 };
  assert.equal(shouldRollbackSave(failed), true);
  assert.equal(shouldRollbackSave(denied), true);
  assert.equal(shouldRollbackSave(ok), false);
});
